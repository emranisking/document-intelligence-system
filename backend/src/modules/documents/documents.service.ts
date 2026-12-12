import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import { Db } from '../../database/db';
import { Storage } from '../../infrastructure/storage';
import { AuthUser } from '../auth/auth';
import { enqueue } from '../processing/outbox.service';

export const FILE_TYPES: Record<string, { type: string; mime: string }> = {
  pdf: { type: 'pdf', mime: 'application/pdf' },
  jpg: { type: 'jpg', mime: 'image/jpeg' },
  jpeg: { type: 'jpg', mime: 'image/jpeg' },
  png: { type: 'png', mime: 'image/png' },
  tif: { type: 'tiff', mime: 'image/tiff' },
  tiff: { type: 'tiff', mime: 'image/tiff' },
  xlsx: { type: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  xls: { type: 'xls', mime: 'application/vnd.ms-excel' },
  csv: { type: 'csv', mime: 'text/csv' },
};

const MAGIC: Record<string, (head: Buffer) => boolean> = {
  pdf: (h) => h.includes('%PDF-'),
  jpg: (h) => h.subarray(0, 3).toString('hex') === 'ffd8ff',
  png: (h) => h.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
  tiff: (h) => ['49492a00', '4d4d002a', '49492b00', '4d4d002b'].includes(h.subarray(0, 4).toString('hex')),
  xlsx: (h) => h.subarray(0, 4).toString('hex') === '504b0304',
  xls: (h) => h.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1',
  csv: (h) => !h.includes(0),
};

export const isUuid = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

const SUMMARY = `d.id, d.filename, d.file_type, d.size_bytes::int AS size_bytes, d.status, d.index_status, d.error_code,
  d.error_message, d.uploaded_at, d.completed_at,
  (SELECT count(*)::int FROM invoices i WHERE i.document_id=d.id) AS invoice_count,
  (SELECT count(*)::int FROM validation_errors v JOIN invoices i ON i.id=v.invoice_id WHERE i.document_id=d.id) AS issue_count`;

@Injectable()
export class DocumentsService {
  constructor(private readonly db: Db, private readonly storage: Storage) {}

  /** Each file is accepted or rejected on its own, so one bad file never blocks the batch. */
  async upload(user: AuthUser, files: Express.Multer.File[]) {
    const results: any[] = [];
    for (const file of files) {
      // browsers send UTF-8 names which the multipart parser reads as latin1
      const filename = Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[\u0000-\u001f\\/]/g, '_').slice(-200);
      try {
        const known = FILE_TYPES[filename.split('.').pop()!.toLowerCase()];
        const handle = await fs.promises.open(file.path);
        const head = Buffer.alloc(8192);
        const { bytesRead } = await handle.read(head, 0, head.length, 0);
        await handle.close();
        const reason = !known ? 'Unsupported file format' : !file.size ? 'The file is empty'
          : !MAGIC[known.type](head.subarray(0, bytesRead)) ? 'File content does not match its extension' : null;
        if (reason) {
          results.push({ filename, status: 'REJECTED', error: reason });
          continue;
        }
        const hash = createHash('sha256');
        for await (const chunk of fs.createReadStream(file.path)) hash.update(chunk as Buffer);
        const id = randomUUID();
        const key = `original/${user.tenantId}/${id}.${known.type}`;
        await this.storage.put(key, file.path);
        await this.db.transaction(async (q) => {
          await q(
            `INSERT INTO documents (id, tenant_id, uploaded_by, filename, file_type, size_bytes, storage_key, file_hash)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [id, user.tenantId, user.id, filename, known.type, file.size, key, hash.digest('hex')],
          );
          await q(`INSERT INTO processing_history (document_id, version, stage, status) VALUES ($1,1,'upload','SUCCEEDED')`, [id]);
          await enqueue(q, 'extraction', id, 1);
        });
        results.push({ id, filename, status: 'QUEUED' });
      } finally {
        await fs.promises.rm(file.path, { force: true });
      }
    }
    return { documents: results };
  }

  async list(user: AuthUser, status?: string, page = 1, pageSize = 20) {
    const size = Math.min(Math.max(pageSize || 20, 1), 100);
    const params = [user.tenantId, status || null];
    const where = 'd.tenant_id=$1 AND ($2::text IS NULL OR d.status=$2)';
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total FROM documents d WHERE ${where}`, params);
    const items = await this.db.query(
      `SELECT ${SUMMARY} FROM documents d WHERE ${where} ORDER BY d.uploaded_at DESC, d.id LIMIT $3 OFFSET $4`,
      [...params, size, (Math.max(page || 1, 1) - 1) * size],
    );
    return { items, total, page: Math.max(page || 1, 1), pageSize: size };
  }

  async stats(user: AuthUser) {
    const rows = await this.db.query(`SELECT status, count(*)::int AS count FROM documents WHERE tenant_id=$1 GROUP BY status`,
      [user.tenantId]);
    const by = Object.fromEntries(rows.map((r) => [r.status, r.count]));
    const total = rows.reduce((sum, r) => sum + r.count, 0);
    const done = (by.COMPLETED ?? 0) + (by.NEEDS_REVIEW ?? 0) + (by.FAILED ?? 0);
    return { total, completed: by.COMPLETED ?? 0, needsReview: by.NEEDS_REVIEW ?? 0, failed: by.FAILED ?? 0, processing: total - done };
  }

  async find(user: AuthUser, id: string) {
    const rows = isUuid(id)
      ? await this.db.query(`SELECT ${SUMMARY}, d.storage_key, d.version FROM documents d WHERE d.id=$1 AND d.tenant_id=$2`, [id, user.tenantId])
      : [];
    if (!rows.length) throw new NotFoundException('Document not found');
    return rows[0];
  }

  async status(user: AuthUser, id: string) {
    const document = await this.find(user, id);
    const history = await this.db.query(
      `SELECT stage, status, attempt, message, duration_ms, version, created_at FROM processing_history WHERE document_id=$1 ORDER BY id`,
      [id],
    );
    return { id, status: document.status, indexStatus: document.index_status,
      error: document.error_code ? { code: document.error_code, message: document.error_message } : null, history };
  }

  /** Paginated: a ledger can hold thousands of records. */
  async results(user: AuthUser, id: string, page = 1, pageSize = 50) {
    const document = await this.find(user, id);
    const size = Math.min(Math.max(pageSize || 50, 1), 200);
    const current = Math.max(page || 1, 1);
    const [{ total }] = await this.db.query('SELECT count(*)::int AS total FROM invoices WHERE document_id=$1', [id]);
    // records that need a person come first
    const invoices = await this.db.query(
      `SELECT * FROM invoices WHERE document_id=$1 ORDER BY (review_status='NEEDS_REVIEW') DESC, record_index LIMIT $2 OFFSET $3`,
      [id, size, (current - 1) * size]);
    const ids = invoices.map((i) => i.id);
    const [errors, corrections, comparisons] = await Promise.all([
      this.db.query('SELECT * FROM validation_errors WHERE invoice_id = ANY($1) ORDER BY id', [ids]),
      this.db.query(
        `SELECT c.*, u.email AS corrected_by FROM invoice_corrections c JOIN users u ON u.id=c.user_id
          WHERE invoice_id = ANY($1) ORDER BY c.id`, [ids]),
      this.db.query(
        `SELECT c.*, a.document_id AS document_a, b.document_id AS document_b, da.filename AS filename_a, db.filename AS filename_b
           FROM document_comparisons c
           JOIN invoices a ON a.id=c.invoice_a JOIN invoices b ON b.id=c.invoice_b
           JOIN documents da ON da.id=a.document_id JOIN documents db ON db.id=b.document_id
          WHERE c.invoice_a = ANY($1) OR c.invoice_b = ANY($1)`, [ids]),
    ]);
    return {
      documentId: id,
      status: document.status,
      total,
      page: current,
      pageSize: size,
      invoices: invoices.map((i) => ({
        id: i.id, recordType: i.record_type, documentType: i.document_type, reviewStatus: i.review_status, revision: i.revision,
        data: i.data, originalData: i.original_data, fields: i.fields, pageNumbers: i.page_numbers, source: i.source,
        extraction: i.extraction,
        validationErrors: errors.filter((e) => e.invoice_id === i.id).map((e) => ({
          field: e.field_name, code: e.error_code, severity: e.severity, message: e.message,
          expected: e.expected_value, actual: e.actual_value })),
        corrections: corrections.filter((c) => c.invoice_id === i.id).map((c) => ({
          field: c.field_name, oldValue: c.old_value, newValue: c.new_value, by: c.corrected_by, at: c.corrected_at })),
        comparisons: comparisons.filter((c) => c.invoice_a === i.id || c.invoice_b === i.id),
      })),
    };
  }

  async pages(user: AuthUser, id: string) {
    await this.find(user, id);
    return this.db.query(
      `SELECT page_number, sheet, extracted_text, extraction_method, ocr_confidence::float AS ocr_confidence
         FROM document_pages WHERE document_id=$1 ORDER BY page_number`, [id]);
  }

  async file(user: AuthUser, id: string) {
    const document = await this.find(user, id);
    return { data: await this.storage.get(document.storage_key), filename: document.filename, mime: FILE_TYPES[document.file_type].mime };
  }

  async reprocess(user: AuthUser, id: string) {
    const document = await this.find(user, id);
    await this.db.transaction(async (q) => {
      const [row] = await q('SELECT * FROM documents WHERE id=$1 FOR UPDATE', [id]);
      const indexOnly = row.status !== 'FAILED' && row.index_status === 'FAILED';
      if (row.status !== 'FAILED' && !indexOnly) throw new ConflictException('Only failed jobs can be reprocessed');
      const [{ version }] = await q(
        `UPDATE documents SET version=version+1, updated_at=now(), index_status='PENDING',
           status = CASE WHEN $2 THEN status ELSE 'QUEUED' END, error_code=NULL, error_message=NULL
         WHERE id=$1 RETURNING version`, [id, indexOnly]);
      await q(`INSERT INTO processing_history (document_id, version, stage, status, message) VALUES ($1,$2,'reprocess','REQUESTED',$3)`,
        [id, version, `by ${user.email}`]);
      await enqueue(q, indexOnly ? 'indexing' : 'extraction', id, version);
    });
    return { id: document.id, status: 'QUEUED' };
  }
}
