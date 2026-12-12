import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Job, UnrecoverableError, Worker } from 'bullmq';
import { config } from '../../config';
import { Db, Query } from '../../database/db';
import { ProcessingClient, ProcessingFailure } from '../../infrastructure/processing-client';
import { QUEUES, redisConnection, Stage } from '../../infrastructure/queues';
import { Storage } from '../../infrastructure/storage';
import { enqueue } from './outbox.service';
import { RecordsService, writeColumns } from './records.service';

/**
 * Queue workers. Each stage is idempotent: it runs only for the document's current version and
 * expected state, and commits its results together with the next stage's outbox event.
 */
@Injectable()
export class PipelineService implements OnModuleInit, OnModuleDestroy {
  private workers: Worker[] = [];

  constructor(
    private readonly db: Db,
    private readonly storage: Storage,
    private readonly processing: ProcessingClient,
    private readonly records: RecordsService,
  ) {}

  onModuleInit() {
    if (config.role === 'api') return;
    const stages: Stage[] = ['extraction', 'ai', 'validation', 'indexing'];
    this.workers = stages.map((stage) => {
      const worker = new Worker(QUEUES[stage], (job) => this.handle(stage, job), {
        connection: redisConnection(),
        prefix: config.queuePrefix,
        concurrency: config.concurrency[stage],
        lockDuration: 120_000,
      });
      worker.on('error', (error) => console.error(`${stage} worker`, error.message));
      // also covers jobs BullMQ gives up on by itself, for example after repeated stalls
      worker.on('failed', (job) => {
        if (job && (job.attemptsMade >= (job.opts.attempts ?? 1) || job.failedReason?.includes('stalled'))) {
          this.markFailed(stage, job).catch((error) => console.error('could not mark failure', error.message));
        }
      });
      return worker;
    });
  }

  async onModuleDestroy() {
    await Promise.all(this.workers.map((w) => w.close()));
  }

  private async handle(stage: Stage, job: Job<{ documentId: string; version: number }>) {
    const { documentId, version } = job.data;
    const started = Date.now();
    const attempt = job.attemptsMade + 1;
    try {
      const ran = await this[stage](documentId, version);
      if (ran) await this.log(this.db.query, documentId, version, stage, 'SUCCEEDED', attempt, null, Date.now() - started);
    } catch (error: any) {
      const failure = error instanceof ProcessingFailure ? error : null;
      const message = failure ? `${failure.code}: ${failure.message}` : 'INTERNAL_ERROR: unexpected processing error';
      if (!failure) console.error(`${stage} ${documentId}`, error);
      const permanent = failure !== null && !failure.transient;
      const final = permanent || attempt >= (job.opts.attempts ?? 1);
      await this.log(this.db.query, documentId, version, stage, final ? 'FAILED' : 'RETRYING', attempt, message, Date.now() - started);
      if (final) await this.markFailed(stage, job, failure?.code ?? 'INTERNAL_ERROR', failure?.message ?? message);
      if (permanent) throw new UnrecoverableError(message);
      throw error;
    }
  }

  private async markFailed(stage: Stage, job: Job, code = 'JOB_FAILED', message = job.failedReason) {
    const { documentId, version } = job.data;
    if (stage === 'indexing') {
      // search indexing failing must not undo a finished extraction
      await this.db.query(`UPDATE documents SET index_status='FAILED' WHERE id=$1 AND version=$2`, [documentId, version]);
      return;
    }
    await this.db.query(
      `UPDATE documents SET status='FAILED', error_code=$3, error_message=$4, updated_at=now()
        WHERE id=$1 AND version=$2 AND status NOT IN ('COMPLETED','NEEDS_REVIEW','FAILED')`,
      [documentId, version, code, String(message ?? '').slice(0, 1000)],
    );
  }

  private log(q: Query, documentId: string, version: number, stage: string, status: string, attempt: number,
    message: string | null, ms: number) {
    return q(
      `INSERT INTO processing_history (document_id, version, stage, status, attempt, message, duration_ms)
       SELECT $1,$2,$3,$4,$5,$6,$7 WHERE EXISTS (SELECT 1 FROM documents WHERE id=$1)`,
      [documentId, version, stage, status, attempt, message, ms],
    );
  }

  /** Claims the document for a stage; returns null when the job is stale or already done. */
  private async claim(documentId: string, version: number, from: string[], status: string) {
    const [document] = await this.db.query(
      `UPDATE documents SET status=$4, error_code=NULL, error_message=NULL, updated_at=now()
        WHERE id=$1 AND version=$2 AND status = ANY($3) RETURNING *`,
      [documentId, version, from, status],
    );
    return document ?? null;
  }

  private async locked(q: Query, documentId: string, version: number, status: string) {
    const rows = await q('SELECT * FROM documents WHERE id=$1 AND version=$2 AND status=$3 FOR UPDATE', [documentId, version, status]);
    return rows[0];
  }

  private async extraction(documentId: string, version: number): Promise<boolean> {
    const document = await this.claim(documentId, version, ['QUEUED', 'EXTRACTING_TEXT'], 'EXTRACTING_TEXT');
    if (!document) return false;
    const parsed = await this.processing.parse(document.filename, await this.storage.get(document.storage_key));
    await this.db.transaction(async (q) => {
      if (!(await this.locked(q, documentId, version, 'EXTRACTING_TEXT'))) return;
      await q('DELETE FROM document_pages WHERE document_id=$1', [documentId]);
      for (const page of parsed.pages) {
        await q(
          `INSERT INTO document_pages (document_id, page_number, sheet, extracted_text, extraction_method, ocr_confidence)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [documentId, page.page_number, page.sheet, page.text.replace(/\u0000/g, ''), page.method, page.ocr_confidence],
        );
      }
      await q(`UPDATE documents SET status='EXTRACTING_DATA', parse_meta=$2 WHERE id=$1`,
        [documentId, JSON.stringify({ register_records: parsed.register_records, register_pages: parsed.register_pages })]);
      await enqueue(q, 'ai', documentId, version);
    });
    return true;
  }

  private async ai(documentId: string, version: number): Promise<boolean> {
    const document = await this.claim(documentId, version, ['EXTRACTING_DATA'], 'EXTRACTING_DATA');
    if (!document) return false;
    const pages = await this.db.query(
      `SELECT page_number, sheet, extracted_text AS text, ocr_confidence::float AS ocr_confidence
         FROM document_pages WHERE document_id=$1 ORDER BY page_number`,
      [documentId],
    );
    const { records } = await this.processing.extract({ pages, ...document.parse_meta });
    if (!records.length) throw new ProcessingFailure('NO_INVOICE_DATA', 'No invoice data was found in the document', false);
    await this.db.transaction(async (q) => {
      if (!(await this.locked(q, documentId, version, 'EXTRACTING_DATA'))) return;
      await q('DELETE FROM invoices WHERE document_id=$1', [documentId]);
      for (const [index, record] of records.entries()) {
        const [{ id }] = await q(
          `INSERT INTO invoices (tenant_id, document_id, record_index, record_type, document_type, data, original_data,
             fields, page_numbers, source, extraction)
           VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10) RETURNING id`,
          [document.tenant_id, documentId, index, record.record_type, record.document_type, JSON.stringify(record.data),
            JSON.stringify(record.fields), record.page_numbers, JSON.stringify(record.source), JSON.stringify(record.extraction)],
        );
        await writeColumns(q, id, record.data);
      }
      await q(`UPDATE documents SET status='VALIDATING_DATA' WHERE id=$1`, [documentId]);
      await enqueue(q, 'validation', documentId, version);
    });
    return true;
  }

  private async validation(documentId: string, version: number): Promise<boolean> {
    return this.db.transaction(async (q) => {
      const document = await this.locked(q, documentId, version, 'VALIDATING_DATA');
      if (!document) return false;
      const invoices = await q('SELECT id FROM invoices WHERE document_id=$1 ORDER BY record_index', [documentId]);
      await this.records.revalidate(q, document.tenant_id, invoices.map((i) => i.id), true);
      await this.records.refreshDocument(q, documentId);
      await q('UPDATE documents SET completed_at=now() WHERE id=$1', [documentId]);
      await enqueue(q, 'indexing', documentId, version);
      return true;
    });
  }

  private async indexing(documentId: string, version: number): Promise<boolean> {
    const [document] = await this.db.query('SELECT * FROM documents WHERE id=$1 AND version=$2', [documentId, version]);
    if (!document) return false;
    const pages = await this.db.query('SELECT extracted_text FROM document_pages WHERE document_id=$1 ORDER BY page_number', [documentId]);
    const invoices = await this.db.query('SELECT data FROM invoices WHERE document_id=$1 ORDER BY record_index', [documentId]);
    // a compact sentence per invoice embeds far better than raw page text
    const summaries = invoices.map(({ data }) =>
      [`Invoice ${data.invoice_number ?? ''} from ${data.supplier_name ?? 'unknown supplier'} to ${data.customer_name ?? 'unknown customer'}.`,
        (data.line_items ?? []).map((i: any) => i.description).filter(Boolean).join(', ')].join(' '));
    // a register is already covered row by row, so only its first part is indexed as free text
    const body = pages.length
      ? await this.processing.embed(pages.map((p) => p.extracted_text.slice(0, 20_000)).slice(0, 2000), true)
      : { texts: [], vectors: [] };
    const head: { texts: string[]; vectors: number[][] } = { texts: [], vectors: [] };
    for (let i = 0; i < summaries.length; i += 500) {
      const batch = await this.processing.embed(summaries.slice(i, i + 500));
      head.texts.push(...batch.texts);
      head.vectors.push(...batch.vectors);
    }
    await this.db.transaction(async (q) => {
      const [current] = await q('SELECT * FROM documents WHERE id=$1 AND version=$2 FOR UPDATE', [documentId, version]);
      if (!current) return;
      await q('DELETE FROM document_chunks WHERE document_id=$1', [documentId]);
      const texts = [...head.texts, ...body.texts];
      const vectors = [...head.vectors, ...body.vectors];
      for (let i = 0; i < texts.length; i++) {
        await q('INSERT INTO document_chunks (tenant_id, document_id, content, embedding) VALUES ($1,$2,$3,$4)',
          [document.tenant_id, documentId, texts[i].replace(/\u0000/g, ''), JSON.stringify(vectors[i])]);
      }
      await q(`UPDATE documents SET index_status='INDEXED' WHERE id=$1`, [documentId]);
    });
    return true;
  }
}
