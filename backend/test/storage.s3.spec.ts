/** The S3 driver (used with MinIO) against the moto S3 emulator. */
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const port = 8766;
let server: ChildProcess;

beforeAll(async () => {
  Object.assign(process.env, {
    STORAGE_DRIVER: 's3', S3_ENDPOINT: `http://127.0.0.1:${port}`, S3_ACCESS_KEY: 'test', S3_SECRET_KEY: 'test-secret',
  });
  server = spawn(process.env.PYTHON ?? 'python3', ['-m', 'moto.server', '-p', String(port)], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}`).then(() => true).catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('S3 emulator did not start');
});

afterAll(() => server?.kill());

it('creates the bucket and round-trips a file', async () => {
  const { Storage } = require('../src/infrastructure/storage');
  const storage = new Storage();
  await storage.onModuleInit();
  await storage.onModuleInit(); // existing bucket is fine
  const source = path.join(os.tmpdir(), `s3-${Date.now()}.bin`);
  fs.writeFileSync(source, Buffer.from([1, 2, 3, 0, 255]));
  await storage.put('original/t/one.bin', source);
  expect([...(await storage.get('original/t/one.bin'))]).toEqual([1, 2, 3, 0, 255]);
  fs.rmSync(source);
});
