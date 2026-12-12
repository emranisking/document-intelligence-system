import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Post } from '@nestjs/common';
import { Db } from '../../database/db';
import { ProcessingClient } from '../../infrastructure/processing-client';
import { AuthUser, User } from '../auth/auth';
import { isUuid } from '../documents/documents.service';

@Controller('api/comparisons')
export class ComparisonController {
  constructor(private readonly db: Db, private readonly processing: ProcessingClient) {}

  /** Automatic cross-checks between documents that share an invoice number. */
  @Get()
  list(@User() user: AuthUser) {
    return this.db.query(
      `SELECT c.id, c.status, c.fields, c.created_at, a.invoice_number, a.document_id AS document_a, b.document_id AS document_b,
              da.filename AS filename_a, db.filename AS filename_b
         FROM document_comparisons c JOIN invoices a ON a.id=c.invoice_a JOIN invoices b ON b.id=c.invoice_b
         JOIN documents da ON da.id=a.document_id JOIN documents db ON db.id=b.document_id
        WHERE c.tenant_id=$1 ORDER BY (c.status='MISMATCH') DESC, c.created_at DESC LIMIT 200`,
      [user.tenantId],
    );
  }

  /** Compare any two documents on demand. Spreadsheet rows are matched by invoice number. */
  @Post()
  @HttpCode(200)
  async compare(@User() user: AuthUser, @Body() body: any) {
    const load = async (id: unknown) => {
      const rows = isUuid(String(id))
        ? await this.db.query(
            `SELECT i.invoice_number, i.data, d.filename FROM invoices i JOIN documents d ON d.id=i.document_id
              WHERE d.id=$1 AND d.tenant_id=$2 ORDER BY i.record_index`, [id, user.tenantId])
        : [];
      if (!rows.length) throw new NotFoundException('Document not found or it has no extracted invoices');
      return rows;
    };
    if (body?.documentA === body?.documentB) throw new BadRequestException('Choose two different documents');
    const [a, b] = [await load(body?.documentA), await load(body?.documentB)];
    const key = (n: string | null) => (n ?? '').toUpperCase();
    let pairs = a.flatMap((x) => b.filter((y) => key(x.invoice_number) && key(x.invoice_number) === key(y.invoice_number)).map((y) => [x, y]));
    if (!pairs.length && a.length === 1 && b.length === 1) pairs = [[a[0], b[0]]];
    const results = [];
    for (const [x, y] of pairs) {
      results.push({ invoiceNumber: x.invoice_number ?? y.invoice_number, ...(await this.processing.compare(x.data, y.data)) });
    }
    return { documentA: a[0].filename, documentB: b[0].filename, matched: results.length, results };
  }
}
