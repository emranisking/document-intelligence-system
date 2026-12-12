import { Injectable } from '@nestjs/common';
import { Db, Query } from '../../database/db';
import { ProcessingClient } from '../../infrastructure/processing-client';

const AMOUNT = /^-?\d{1,14}(\.\d+)?$/;
export const amount = (v: unknown) => (v !== null && v !== undefined && AMOUNT.test(String(v)) ? String(v) : null);
export const isoDate = (v: unknown) => {
  const text = String(v ?? '');
  const parsed = new Date(`${text}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !isNaN(+parsed) && parsed.toISOString().startsWith(text) ? text : null;
};

/** Writes the queryable columns and line items that mirror an invoice's JSON data. */
export async function writeColumns(q: Query, invoiceId: string, data: any) {
  await q(
    `UPDATE invoices SET invoice_number=$2, invoice_date=$3, supplier_name=$4, customer_name=$5, subtotal=$6,
       tax=$7, total=$8, discount=$9, shipping=$10, currency=$11, data=$12 WHERE id=$1`,
    [invoiceId, data.invoice_number, isoDate(data.invoice_date), data.supplier_name, data.customer_name,
      amount(data.subtotal), amount(data.tax), amount(data.total), amount(data.discount), amount(data.shipping),
      data.currency, JSON.stringify(data)],
  );
  await q('DELETE FROM invoice_line_items WHERE invoice_id=$1', [invoiceId]);
  for (const [position, item] of (data.line_items ?? []).entries()) {
    await q(
      `INSERT INTO invoice_line_items (invoice_id, position, description, quantity, unit_price, line_total)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [invoiceId, position, item.description, amount(item.quantity), amount(item.unit_price), amount(item.total)],
    );
  }
}

/** Re-runs every check for invoices: field and arithmetic rules, duplicates and cross-document matches. */
@Injectable()
export class RecordsService {
  constructor(private readonly db: Db, private readonly processing: ProcessingClient) {}

  /** Invoices in other documents that carry the same invoice number. */
  private related(q: Query, invoice: any) {
    return q(
      `SELECT i.*, d.filename, d.file_hash FROM invoices i JOIN documents d ON d.id = i.document_id
        WHERE i.tenant_id = $1 AND i.document_id <> $2 AND upper(i.invoice_number) = upper($3)
        ORDER BY i.created_at, i.id`,
      [invoice.tenant_id, invoice.document_id, invoice.invoice_number],
    );
  }

  /**
   * Validates the given invoices and their counterparts, inside the caller's transaction.
   * A per-tenant lock means two copies processed at the same time still see each other.
   */
  async revalidate(q: Query, tenantId: string, invoiceIds: string[], keepApproval = false): Promise<void> {
    await q('SELECT pg_advisory_xact_lock(hashtext($1))', [tenantId]);
    const targets = new Set(invoiceIds);
    for (const id of invoiceIds) {
      const [invoice] = await q('SELECT * FROM invoices WHERE id=$1', [id]);
      if (invoice?.invoice_number) for (const other of await this.related(q, invoice)) targets.add(other.id);
    }
    // field and arithmetic rules for all targets in one call, then duplicates and matches one by one
    const rows = await q(
      `SELECT i.*, d.file_hash, d.uploaded_at FROM invoices i JOIN documents d ON d.id=i.document_id
        WHERE i.id = ANY($1) ORDER BY i.created_at, i.document_id, i.record_index`,
      [[...targets]],
    );
    const results = await this.processing.validate(rows.map((i) => ({
      record_type: i.record_type, document_type: i.document_type, data: i.data, fields: i.fields })));
    const documents = new Set<string>();
    for (const [index, invoice] of rows.entries()) {
      await this.check(q, invoice, results[index], keepApproval && !invoiceIds.includes(invoice.id));
      documents.add(invoice.document_id);
    }
    for (const documentId of documents) await this.refreshDocument(q, documentId);
  }

  private async check(q: Query, invoice: any, issues: any[], keepApproval: boolean) {
    const invoiceId = invoice.id;
    const add = (field: string | null, code: string, severity: string, message: string, expected?: string, actual?: string) =>
      issues.push({ field, code, severity, message, expected: expected ?? null, actual: actual ?? null });

    await q('DELETE FROM document_comparisons WHERE invoice_a=$1 OR invoice_b=$1', [invoiceId]);
    const related = invoice.invoice_number ? await this.related(q, invoice) : [];
    const earlier = (other: any) =>
      other.created_at < invoice.created_at || (+other.created_at === +invoice.created_at && other.id < invoice.id);

    for (const other of related) {
      const comparison = await this.processing.compare(invoice.data, other.data);
      const supplier = comparison.fields.find((f) => f.field === 'supplier_name');
      if (supplier?.result === 'MISMATCH') continue; // same number, different supplier: unrelated invoices
      const [a, b, result] = earlier(other)
        ? [other.id, invoice.id, await this.processing.compare(other.data, invoice.data)]
        : [invoice.id, other.id, comparison];
      await q(
        `INSERT INTO document_comparisons (tenant_id, invoice_a, invoice_b, status, fields) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (invoice_a, invoice_b) DO UPDATE SET status=excluded.status, fields=excluded.fields`,
        [invoice.tenant_id, a, b, result.status, JSON.stringify(result.fields)],
      );
      const differing = comparison.fields.filter((f) => f.result === 'MISMATCH').map((f) => f.field);
      if (invoice.record_type === 'DOCUMENT' && other.record_type === 'DOCUMENT') {
        if (earlier(other)) {
          add('invoice_number', differing.length ? 'POTENTIAL_DUPLICATE' : 'DUPLICATE_INVOICE', 'ERROR',
            differing.length
              ? `Same supplier and invoice number as ${other.filename}, but ${differing.join(', ')} differ`
              : `Duplicate of an invoice already received in ${other.filename}`);
        }
      } else if (invoice.record_type === 'DOCUMENT' && differing.length) {
        for (const f of comparison.fields.filter((f) => f.result === 'MISMATCH')) {
          add(f.field, 'CROSS_CHECK_MISMATCH', 'ERROR', `Differs from the spreadsheet record in ${other.filename}`,
            String(f.value_b), String(f.value_a));
        }
      }
    }
    if (invoice.record_type === 'DOCUMENT') {
      const [sameFile] = await q(
        `SELECT filename FROM documents WHERE tenant_id=$1 AND file_hash=$2 AND id<>$3 AND uploaded_at < $4 LIMIT 1`,
        [invoice.tenant_id, invoice.file_hash, invoice.document_id, invoice.uploaded_at],
      );
      if (sameFile) add(null, 'DUPLICATE_FILE', 'ERROR', `This exact file was already uploaded as ${sameFile.filename}`);
    }

    // an approval survives a re-check only while nothing new has turned up
    const before = await q('SELECT field_name, error_code, actual_value FROM validation_errors WHERE invoice_id=$1', [invoiceId]);
    const seen = new Set(before.map((e) => `${e.field_name}|${e.error_code}|${e.actual_value}`));
    const nothingNew = issues.every((i) => seen.has(`${i.field}|${i.code}|${i.actual}`));
    await q('DELETE FROM validation_errors WHERE invoice_id=$1', [invoiceId]);
    for (const issue of issues) {
      await q(
        `INSERT INTO validation_errors (invoice_id, field_name, error_code, severity, message, expected_value, actual_value)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [invoiceId, issue.field, issue.code, issue.severity, issue.message, issue.expected, issue.actual],
      );
    }
    const status = issues.length ? 'NEEDS_REVIEW' : 'VALID';
    await q(`UPDATE invoices SET review_status = CASE WHEN $3 AND review_status='APPROVED' THEN 'APPROVED' ELSE $2 END WHERE id=$1`,
      [invoiceId, status, keepApproval && nothingNew]);
  }

  async refreshDocument(q: Query, documentId: string) {
    await q(
      `UPDATE documents d SET updated_at=now(), status = CASE WHEN EXISTS
         (SELECT 1 FROM invoices WHERE document_id=d.id AND review_status='NEEDS_REVIEW') THEN 'NEEDS_REVIEW' ELSE 'COMPLETED' END
       WHERE d.id=$1 AND d.status IN ('VALIDATING_DATA','COMPLETED','NEEDS_REVIEW')`,
      [documentId],
    );
  }
}
