import { BadRequestException, Body, ConflictException, Controller, HttpCode, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { Db } from '../../database/db';
import { AuthUser, Roles, User } from '../auth/auth';
import { DocumentsService, isUuid } from '../documents/documents.service';
import { enqueue } from '../processing/outbox.service';
import { amount, isoDate, RecordsService, writeColumns } from '../processing/records.service';

const TEXT = ['invoice_number', 'supplier_name', 'customer_name', 'currency'];
const MONEY = ['subtotal', 'tax', 'total', 'discount', 'shipping'];

export function cleanChange(field: string, value: unknown): any {
  const empty = value === null || value === '';
  if (field === 'line_items') {
    if (!Array.isArray(value) || value.length > 1000) throw new BadRequestException('line_items must be a list');
    return value.map((item: any) => ({
      description: item?.description ? String(item.description).slice(0, 500) : null,
      quantity: cleanChange('quantity', item?.quantity ?? null),
      unit_price: cleanChange('unit_price', item?.unit_price ?? null),
      total: cleanChange('total', item?.total ?? null),
    }));
  }
  if ([...MONEY, 'quantity', 'unit_price'].includes(field)) {
    if (empty) return null;
    const text = String(value).replace(/,/g, '').trim();
    if (!amount(text)) throw new BadRequestException(`${field} must be a number`);
    return text;
  }
  if (field === 'invoice_date') {
    if (empty) return null;
    if (!isoDate(value)) throw new BadRequestException('invoice_date must be a real date as YYYY-MM-DD');
    return String(value);
  }
  if (TEXT.includes(field)) {
    if (empty) return null;
    const text = String(value).trim().slice(0, 300);
    return field === 'currency' ? text.toUpperCase() : text;
  }
  throw new BadRequestException(`Field "${field}" cannot be corrected`);
}

@Controller('api')
export class CorrectionsController {
  constructor(private readonly db: Db, private readonly records: RecordsService, private readonly documents: DocumentsService) {}

  /** Body: { invoiceId?, revision?, changes: { field: value } }. invoiceId is optional for single invoice files. */
  @Roles('admin', 'reviewer')
  @Patch('documents/:id/corrections')
  async correct(@User() user: AuthUser, @Param('id') id: string, @Body() body: any) {
    const document = await this.documents.find(user, id);
    const changes = body?.changes;
    if (!changes || typeof changes !== 'object' || !Object.keys(changes).length) throw new BadRequestException('changes is required');
    if (!['COMPLETED', 'NEEDS_REVIEW'].includes(document.status)) throw new ConflictException('Document is still processing');
    const cleaned = Object.entries(changes).map(([field, value]) => [field, cleanChange(field, value)] as const);

    await this.db.transaction(async (q) => {
      const invoices = await q('SELECT * FROM invoices WHERE document_id=$1 FOR UPDATE', [id]);
      const invoice = body.invoiceId ? invoices.find((i) => i.id === body.invoiceId) : invoices.length === 1 ? invoices[0] : null;
      if (!invoice) throw new BadRequestException('invoiceId is required and must belong to this document');
      if (body.revision !== undefined && body.revision !== invoice.revision) {
        throw new ConflictException('Someone else changed this invoice. Reload and try again');
      }
      const data = { ...invoice.data };
      const fields = { ...invoice.fields };
      for (const [field, value] of cleaned) {
        const show = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
        if (show(data[field]) === show(value)) continue;
        await q('INSERT INTO invoice_corrections (invoice_id, user_id, field_name, old_value, new_value) VALUES ($1,$2,$3,$4,$5)',
          [invoice.id, user.id, field, show(data[field]), show(value)]);
        data[field] = value;
        fields[field] = { ...(fields[field] ?? {}), status: 'CORRECTED', confidence: 1, note: null };
      }
      await writeColumns(q, invoice.id, data);
      await q('UPDATE invoices SET fields=$2, revision=revision+1 WHERE id=$1', [invoice.id, JSON.stringify(fields)]);
      await this.records.revalidate(q, user.tenantId, [invoice.id]);
      const [current] = await q('SELECT version FROM documents WHERE id=$1', [id]);
      await q(`INSERT INTO processing_history (document_id, version, stage, status, message) VALUES ($1,$2,'correction','SUCCEEDED',$3)`,
        [id, current.version, `by ${user.email}`]);
      // search must reflect the corrected values
      await q(`DELETE FROM outbox_events WHERE document_id=$1 AND published_at IS NULL AND queue='indexing'`, [id]);
      const [{ version }] = await q('UPDATE documents SET version=version+1 WHERE id=$1 RETURNING version', [id]);
      await enqueue(q, 'indexing', id, version);
    });
    return this.documents.results(user, id);
  }

  /** A reviewer accepts an invoice as it stands, warnings included. */
  @Roles('admin', 'reviewer')
  @Post('invoices/:id/approve')
  @HttpCode(200)
  async approve(@User() user: AuthUser, @Param('id') id: string) {
    await this.db.transaction(async (q) => {
      const [invoice] = isUuid(id) ? await q('SELECT * FROM invoices WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [id, user.tenantId]) : [];
      if (!invoice) throw new NotFoundException('Invoice not found');
      await q(`UPDATE invoices SET review_status='APPROVED' WHERE id=$1`, [id]);
      await q(`INSERT INTO invoice_corrections (invoice_id, user_id, field_name, old_value, new_value)
               VALUES ($1,$2,'review_status',$3,'APPROVED')`, [id, user.id, invoice.review_status]);
      await this.records.refreshDocument(q, invoice.document_id);
    });
    return { id, reviewStatus: 'APPROVED' };
  }
}
