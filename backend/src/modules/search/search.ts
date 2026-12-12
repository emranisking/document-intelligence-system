import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { config } from '../../config';
import { Db } from '../../database/db';
import { ProcessingClient } from '../../infrastructure/processing-client';
import { AuthUser, User } from '../auth/auth';
import { amount, isoDate } from '../processing/records.service';

const like = (value: string) => `%${value.replace(/[\\%_]/g, '\\$&')}%`;

@Controller('api/documents')
export class SearchController {
  constructor(private readonly db: Db, private readonly processing: ProcessingClient) {}

  /** Documents allowed by the structured filters. Tenant scoping is always the first condition. */
  private filters(user: AuthUser, f: Record<string, string>) {
    const params: unknown[] = [user.tenantId];
    const where = ['d.tenant_id = $1'];
    const invoice: string[] = [];
    const bind = (value: unknown) => `$${params.push(value)}`;
    const text = (name: string) => (typeof f[name] === 'string' ? f[name].trim().slice(0, 300) : '');
    if (text('invoiceNumber')) invoice.push(`i.invoice_number ILIKE ${bind(like(text('invoiceNumber')))}`);
    if (text('supplier')) invoice.push(`i.supplier_name ILIKE ${bind(like(text('supplier')))}`);
    if (text('customer')) invoice.push(`i.customer_name ILIKE ${bind(like(text('customer')))}`);
    if (text('currency')) invoice.push(`i.currency = ${bind(text('currency').toUpperCase())}`);
    for (const [name, column, operator, parse] of [
      ['dateFrom', 'i.invoice_date', '>=', isoDate], ['dateTo', 'i.invoice_date', '<=', isoDate],
      ['minTotal', 'i.total', '>=', amount], ['maxTotal', 'i.total', '<=', amount],
    ] as const) {
      if (!text(name)) continue;
      const value = parse(text(name));
      if (value === null) throw new BadRequestException(`${name} is not valid`);
      invoice.push(`${column} ${operator} ${bind(value)}`);
    }
    if (invoice.length) where.push(`EXISTS (SELECT 1 FROM invoices i WHERE i.document_id=d.id AND ${invoice.join(' AND ')})`);
    if (text('status')) where.push(`d.status = ${bind(text('status'))}`);
    if (text('fileType')) where.push(`d.file_type = ${bind(text('fileType'))}`);
    return { params, where: where.join(' AND ') };
  }

  private async keyword(q: string, base: { params: unknown[]; where: string }) {
    const params = [...base.params, like(q), q];
    const p = base.params.length + 1;
    return this.db.query<{ id: string; snippet: string | null }>(
      `WITH allowed AS (SELECT d.id, d.filename, d.uploaded_at FROM documents d WHERE ${base.where}),
       hits AS (
         SELECT a.id, 2.0 AS score, NULL::text AS snippet FROM allowed a JOIN invoices i ON i.document_id=a.id
          WHERE i.invoice_number ILIKE $${p} OR i.supplier_name ILIKE $${p} OR i.customer_name ILIKE $${p}
         UNION ALL SELECT a.id, 1.5, NULL FROM allowed a WHERE a.filename ILIKE $${p}
         UNION ALL SELECT a.id, ts_rank(c.tsv, websearch_to_tsquery('simple', $${p + 1})),
                  left(c.content, 220) FROM allowed a JOIN document_chunks c ON c.document_id=a.id
          WHERE c.tsv @@ websearch_to_tsquery('simple', $${p + 1})
       )
       SELECT h.id, max(h.snippet) AS snippet FROM hits h JOIN allowed a ON a.id=h.id
        GROUP BY h.id, a.uploaded_at ORDER BY max(h.score) DESC, a.uploaded_at DESC LIMIT 50`,
      params,
    );
  }

  private async semantic(q: string, base: { params: unknown[]; where: string }) {
    const { vectors } = await this.processing.embed([q]);
    const p = base.params.length + 1;
    const rows = await this.db.query<{ id: string; snippet: string; similarity: number }>(
      `SELECT * FROM (
         SELECT DISTINCT ON (d.id) d.id, left(c.content, 220) AS snippet,
                (1 - (c.embedding <=> $${p}::vector))::float AS similarity
           FROM document_chunks c JOIN documents d ON d.id=c.document_id
          WHERE ${base.where} ORDER BY d.id, c.embedding <=> $${p}::vector
       ) best WHERE similarity >= $${p + 1} ORDER BY similarity DESC LIMIT 50`,
      [...base.params, JSON.stringify(vectors[0]), config.semanticThreshold],
    );
    // short queries score low in absolute terms, so also cut relative to the best match
    return rows.filter((row) => row.similarity >= rows[0].similarity * 0.6);
  }

  @Get('search')
  async search(@User() user: AuthUser, @Query() query: Record<string, string>) {
    const q = typeof query.q === 'string' ? query.q.trim().slice(0, 500) : '';
    const mode = ['keyword', 'semantic', 'hybrid'].includes(query.mode) ? query.mode : 'hybrid';
    const base = this.filters(user, query);
    let ranked: { id: string; snippet?: string | null; similarity?: number; matched: string[] }[];

    if (!q) {
      const rows = await this.db.query(`SELECT d.id FROM documents d WHERE ${base.where} ORDER BY d.uploaded_at DESC LIMIT 50`, base.params);
      ranked = rows.map((r) => ({ id: r.id, matched: ['filter'] }));
    } else {
      // reciprocal rank fusion combines the two lists without comparing unlike scores
      const merged = new Map<string, any>();
      const lists = [
        ['keyword', mode !== 'semantic' ? await this.keyword(q, base) : []],
        ['semantic', mode !== 'keyword' ? await this.semantic(q, base) : []],
      ] as const;
      for (const [name, rows] of lists) {
        rows.forEach((row: any, rank) => {
          const entry = merged.get(row.id) ?? { id: row.id, score: 0, matched: [], snippet: null };
          entry.score += 1 / (60 + rank);
          entry.matched.push(name);
          entry.snippet ??= row.snippet;
          entry.similarity ??= row.similarity;
          merged.set(row.id, entry);
        });
      }
      ranked = [...merged.values()].sort((a, b) => b.score - a.score).slice(0, 50);
    }

    const ids = ranked.map((r) => r.id);
    const documents = await this.db.query(
      `SELECT d.id, d.filename, d.file_type, d.status, d.uploaded_at,
              (SELECT count(*)::int FROM invoices i WHERE i.document_id=d.id) AS "invoiceCount",
              coalesce((SELECT json_agg(json_build_object('invoiceNumber', i.invoice_number, 'supplier', i.supplier_name,
                'customer', i.customer_name, 'date', i.invoice_date, 'total', i.total::text, 'currency', i.currency))
                FROM (SELECT * FROM invoices WHERE document_id=d.id ORDER BY record_index LIMIT 5) i), '[]') AS invoices
         FROM documents d WHERE d.id = ANY($1) AND d.tenant_id=$2`,
      [ids, user.tenantId],
    );
    const byId = new Map(documents.map((d) => [d.id, d]));
    return {
      mode: q ? mode : 'filter',
      results: ranked.map((r) => ({ ...byId.get(r.id), matched: r.matched, snippet: r.snippet ?? null, similarity: r.similarity ?? null })),
    };
  }
}
