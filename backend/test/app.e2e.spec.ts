/**
 * End to end: real PostgreSQL, Redis, Python processing service and queue workers.
 * Needs DATABASE_URL (an empty database: it is wiped), REDIS_URL and PYTHON with the processing requirements.
 */
import { ChildProcess, execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import request from 'supertest';

const python = process.env.PYTHON ?? 'python3';
const port = 8765;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'docintel-e2e-'));
Object.assign(process.env, {
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://docintel:docintel@localhost:5432/docintel_test',
  PROCESSING_URL: `http://127.0.0.1:${port}`,
  INTERNAL_TOKEN: 'e2e-token',
  STORAGE_DIR: path.join(work, 'storage'),
  QUEUE_PREFIX: `e2e-${Date.now()}`,
  JOB_BACKOFF_MS: '200',
  ACCESS_LOG: 'false',
  RATE_LIMIT: '100000',
});

let processing: ChildProcess;

async function startProcessing() {
  processing = spawn(python, ['-m', 'uvicorn', 'app.main:app', '--port', String(port), '--log-level', 'warning'], {
    cwd: path.resolve(__dirname, '../../processing'),
    env: { ...process.env, LLM_PROVIDER: 'rules' },
    stdio: 'inherit',
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok).catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('processing service did not start');
}

async function stopProcessing() {
  if (!processing) return;
  const exited = new Promise((resolve) => processing.once('exit', resolve));
  processing.kill();
  await exited;
}

describe('Document intelligence API', () => {
  let app: any;
  let http: any;
  let token: string;
  const ids: Record<string, string> = {};
  const auth = () => ({ Authorization: `Bearer ${token}` });
  const fixture = (name: string) => path.join(work, name);

  const upload = async (...names: string[]) => {
    let call = request(http).post('/api/documents/upload').set(auth());
    for (const name of names) call = call.attach('files', fixture(name));
    const response = await call.expect(202);
    for (const d of response.body.documents) ids[d.filename] = d.id;
    return response.body.documents;
  };
  const get = async (url: string) => (await request(http).get(url).set(auth()).expect(200)).body;

  const settle = async (name: string, field = 'status', done = ['COMPLETED', 'NEEDS_REVIEW', 'FAILED']) => {
    for (let i = 0; i < 300; i++) {
      const body = await get(`/api/documents/${ids[name]}/status`);
      if (done.includes(body[field])) return body;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`${name} never finished`);
  };
  const invoice = async (name: string) => (await get(`/api/documents/${ids[name]}/results`)).invoices[0];
  const codes = (record: any) => record.validationErrors.map((e: any) => e.code);

  beforeAll(async () => {
    execFileSync(python, [path.join(__dirname, 'fixtures.py'), work]);
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query(`DROP TABLE IF EXISTS tenants, users, documents, document_pages, invoices, invoice_line_items,
      validation_errors, invoice_corrections, processing_history, document_comparisons, document_chunks,
      outbox_events, schema_migrations CASCADE`);
    await db.end();
    await startProcessing();
    const { createApp } = require('../src/main');
    app = await createApp();
    await app.init();
    http = app.getHttpServer();
    const login = await request(http).post('/api/auth/login').send({ email: 'admin@example.com', password: 'ChangeMe123!' }).expect(200);
    token = login.body.token;
    expect(login.headers['set-cookie'][0]).toMatch(/HttpOnly.*SameSite=Strict/);
  });

  afterAll(async () => {
    await app?.close();
    await stopProcessing();
    fs.rmSync(work, { recursive: true, force: true });
  });

  it('rejects anonymous access and wrong passwords', async () => {
    await request(http).get('/api/documents').expect(401);
    await request(http).post('/api/auth/login').send({ email: 'admin@example.com', password: 'nope' }).expect(401);
  });

  it('reports health', async () => {
    expect((await get('/api/health')).status).toBe('ok');
  });

  it('accepts several files at once and rejects bad ones individually', async () => {
    const documents = await upload('software.pdf', 'chairs.png', 'wrong-total.pdf', 'corrupted.pdf', 'virus.exe');
    expect(documents.map((d: any) => d.status)).toEqual(['QUEUED', 'QUEUED', 'QUEUED', 'QUEUED', 'REJECTED']);
    await request(http).post('/api/documents/upload').set(auth()).expect(400);
  });

  it('processes in the background and records each stage', async () => {
    expect((await settle('software.pdf')).status).toBe('COMPLETED');
    await settle('software.pdf', 'indexStatus', ['INDEXED']);
    const { history } = await get(`/api/documents/${ids['software.pdf']}/status`);
    expect(history.map((h: any) => h.stage)).toEqual(['upload', 'extraction', 'ai', 'validation', 'indexing']);
  });

  it('returns extracted fields with evidence, and OCRs images', async () => {
    const software = await invoice('software.pdf');
    expect(software.data).toMatchObject({ invoice_number: 'E2E-100', total: '1150.00', currency: 'BDT', invoice_date: expect.any(String) });
    expect(software.fields.total.evidence).toContain('1,150.00');
    await settle('chairs.png');
    expect((await invoice('chairs.png')).data).toMatchObject({ invoice_number: 'E2E-200', total: '28600.00' });
  });

  it('flags financial inconsistencies for review', async () => {
    expect((await settle('wrong-total.pdf')).status).toBe('NEEDS_REVIEW');
    expect(codes(await invoice('wrong-total.pdf'))).toContain('TOTAL_MISMATCH');
  });

  it('marks a corrupted file failed without affecting the rest, and allows reprocessing', async () => {
    const failed = await settle('corrupted.pdf');
    expect(failed).toMatchObject({ status: 'FAILED', error: { code: 'CORRUPTED_FILE' } });
    expect(failed.history.filter((h: any) => h.stage === 'extraction')).toHaveLength(1); // permanent: no retries
    await request(http).post(`/api/documents/${ids['corrupted.pdf']}/reprocess`).set(auth()).expect(202);
    expect((await settle('corrupted.pdf')).history.map((h: any) => h.stage)).toContain('reprocess');
    await request(http).post(`/api/documents/${ids['software.pdf']}/reprocess`).set(auth()).expect(409);
  });

  it('detects duplicate invoices and duplicate files', async () => {
    await upload('software-copy.pdf');
    await settle('software-copy.pdf');
    expect(codes(await invoice('software-copy.pdf'))).toEqual(expect.arrayContaining(['DUPLICATE_INVOICE', 'DUPLICATE_FILE']));
    expect(codes(await invoice('software.pdf'))).toEqual([]);
  });

  it('cross-checks a PDF against a spreadsheet', async () => {
    await upload('software-ledger.csv');
    await settle('software-ledger.csv');
    const software = await invoice('software.pdf');
    expect(codes(software)).toContain('CROSS_CHECK_MISMATCH');
    expect(software.reviewStatus).toBe('NEEDS_REVIEW');
    const comparisons = await get('/api/comparisons');
    expect(comparisons[0].status).toBe('MISMATCH');
    const manual = await request(http).post('/api/comparisons').set(auth())
      .send({ documentA: ids['software.pdf'], documentB: ids['software-copy.pdf'] }).expect(200);
    expect(manual.body.results[0].status).toBe('MATCH'); // PDF to PDF
  });

  it('applies manual corrections with validation and an audit trail', async () => {
    const before = await invoice('wrong-total.pdf');
    const url = `/api/documents/${ids['wrong-total.pdf']}/corrections`;
    const expected = (Number(before.data.subtotal) + Number(before.data.tax)).toFixed(2);
    await request(http).patch(url).set(auth()).send({ changes: { total: 'lots' } }).expect(400);
    await request(http).patch(url).set(auth()).send({ changes: { review_status: 'x' } }).expect(400);
    const response = await request(http).patch(url).set(auth())
      .send({ revision: before.revision, changes: { total: expected } }).expect(200);
    const after = response.body.invoices[0];
    expect(codes(after)).not.toContain('TOTAL_MISMATCH');
    expect(after.originalData.total).toBe('999999.00');
    expect(after.corrections[0]).toMatchObject({ field: 'total', oldValue: '999999.00', newValue: expected, by: 'admin@example.com' });
    await request(http).patch(url).set(auth()).send({ revision: before.revision, changes: { total: '1' } }).expect(409);
  });

  it('lets a reviewer approve an invoice', async () => {
    const copy = await invoice('software-copy.pdf');
    await request(http).post(`/api/invoices/${copy.id}/approve`).set(auth()).expect(200);
    expect((await invoice('software-copy.pdf')).reviewStatus).toBe('APPROVED');
    expect((await get(`/api/documents/${ids['software-copy.pdf']}/status`)).status).toBe('COMPLETED');
  });

  it('searches by keyword, filters and meaning', async () => {
    for (const name of ['chairs.png', 'software-ledger.csv']) await settle(name, 'indexStatus', ['INDEXED']);
    const names = (body: any) => body.results.map((r: any) => r.filename);
    expect(names(await get('/api/documents/search?q=E2E-200&mode=keyword'))).toEqual(['chairs.png']);
    expect(names(await get('/api/documents/search?supplier=delta&minTotal=20000'))).toEqual(['chairs.png']);
    expect(names(await get('/api/documents/search?customer=nobody'))).toEqual([]);
    const meaning = await get(`/api/documents/search?q=${encodeURIComponent('furniture for employees to sit on')}&mode=semantic`);
    expect(names(meaning)[0]).toBe('chairs.png');
    const coding = await get(`/api/documents/search?q=${encodeURIComponent('programming work')}&mode=semantic`);
    expect(names(coding)[0]).toMatch(/^software/);
    await request(http).get('/api/documents/search?dateFrom=yesterday').set(auth()).expect(400);
    await request(http).get(`/api/documents/search?q=${encodeURIComponent("' OR 1=1 --")}`).set(auth()).expect(200);
  });

  it('enforces roles and tenant isolation', async () => {
    await request(http).post('/api/users').set(auth()).send({ email: 'viewer@example.com', password: 'viewer-pass-123', role: 'viewer' }).expect(201);
    const viewer = (await request(http).post('/api/auth/login').send({ email: 'viewer@example.com', password: 'viewer-pass-123' })).body.token;
    const asViewer = { Authorization: `Bearer ${viewer}` };
    await request(http).get('/api/documents').set(asViewer).expect(200);
    await request(http).post('/api/documents/upload').set(asViewer).attach('files', fixture('late.pdf')).expect(403);
    await request(http).get('/api/metrics').set(asViewer).expect(403);

    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const { rows } = await db.query(`INSERT INTO tenants (name) VALUES ('other') RETURNING id`);
    await db.query(`UPDATE users SET tenant_id=$1 WHERE email='viewer@example.com'`, [rows[0].id]);
    await db.end();
    const other = (await request(http).post('/api/auth/login').send({ email: 'viewer@example.com', password: 'viewer-pass-123' })).body.token;
    const asOther = { Authorization: `Bearer ${other}` };
    await request(http).get(`/api/documents/${ids['software.pdf']}/results`).set(asOther).expect(404);
    expect((await request(http).get('/api/documents/search?q=E2E').set(asOther).expect(200)).body.results).toEqual([]);
  });

  it('serves the original file and Prometheus metrics', async () => {
    const file = await request(http).get(`/api/documents/${ids['software.pdf']}/file`).set(auth()).expect(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect((await request(http).get('/api/metrics').set(auth()).expect(200)).text).toContain('docintel_queue_jobs');
  });

  it('retries when the processing service is down, fails safely, then recovers', async () => {
    await stopProcessing();
    await upload('late.pdf');
    const failed = await settle('late.pdf');
    expect(failed).toMatchObject({ status: 'FAILED', error: { code: 'PROCESSING_UNAVAILABLE' } });
    expect(failed.history.filter((h: any) => h.status === 'RETRYING')).toHaveLength(2);
    await request(http).get('/api/health').expect(503);
    await request(http).get('/api/documents/search?q=anything&mode=semantic').set(auth()).expect(503);
    await startProcessing();
    await request(http).post(`/api/documents/${ids['late.pdf']}/reprocess`).set(auth()).expect(202);
    expect((await settle('late.pdf')).status).not.toBe('FAILED');
  });

  it('keeps events when the queue is unavailable, and tolerates a repeated job', async () => {
    const { Queues } = require('../src/infrastructure/queues');
    const { OutboxService } = require('../src/modules/processing/outbox.service');
    const queues = app.get(Queues);
    const outbox = app.get(OutboxService);
    await settle('late.pdf', 'indexStatus', ['INDEXED']);
    const before = (await get(`/api/documents/${ids['software.pdf']}/results`)).invoices;

    const broken = jest.spyOn(queues, 'publish').mockRejectedValue(new Error('redis down'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query(`INSERT INTO outbox_events (queue, document_id, version) VALUES ('ai', $1, 1)`, [ids['software.pdf']]);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect((await db.query('SELECT count(*)::int AS n FROM outbox_events WHERE published_at IS NULL')).rows[0].n).toBe(1);
    broken.mockRestore();
    await outbox.flush();
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect((await db.query('SELECT count(*)::int AS n FROM outbox_events WHERE published_at IS NULL')).rows[0].n).toBe(0);
    await db.end();
    // the replayed job found the stage already done and changed nothing
    const after = (await get(`/api/documents/${ids['software.pdf']}/results`)).invoices;
    expect(after.map((i: any) => i.id)).toEqual(before.map((i: any) => i.id));
  });
});
