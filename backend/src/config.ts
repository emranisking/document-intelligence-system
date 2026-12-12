import * as path from 'path';

const env = process.env;
const production = env.NODE_ENV === 'production';

function secret(name: string, devDefault: string): string {
  const value = env[name];
  if (value) return value;
  if (production) throw new Error(`${name} must be set in production`);
  return devDefault;
}

export const config = {
  port: Number(env.PORT ?? 3001),
  role: (env.APP_ROLE ?? 'all') as 'api' | 'worker' | 'all',
  databaseUrl: env.DATABASE_URL ?? 'postgres://docintel:docintel@localhost:5432/docintel',
  redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
  queuePrefix: env.QUEUE_PREFIX ?? 'docintel',
  processingUrl: env.PROCESSING_URL ?? 'http://localhost:8000',
  internalToken: env.INTERNAL_TOKEN ?? '',
  jwtSecret: secret('JWT_SECRET', 'dev-only-secret-change-me'),
  adminEmail: env.ADMIN_EMAIL ?? 'admin@example.com',
  adminPassword: secret('ADMIN_PASSWORD', 'ChangeMe123!'),
  secureCookies: env.SECURE_COOKIES === 'true',
  storageDriver: (env.STORAGE_DRIVER ?? 'local') as 'local' | 's3',
  storageDir: path.resolve(env.STORAGE_DIR ?? './storage'),
  s3: {
    endpoint: env.S3_ENDPOINT,
    bucket: env.S3_BUCKET ?? 'documents',
    region: env.S3_REGION ?? 'us-east-1',
    accessKeyId: env.S3_ACCESS_KEY ?? '',
    secretAccessKey: env.S3_SECRET_KEY ?? '',
  },
  maxFileMb: Number(env.MAX_FILE_MB ?? 50),
  maxFilesPerUpload: Number(env.MAX_FILES_PER_UPLOAD ?? 20),
  jobAttempts: Number(env.JOB_ATTEMPTS ?? 3),
  jobBackoffMs: Number(env.JOB_BACKOFF_MS ?? 2000),
  concurrency: {
    extraction: Number(env.EXTRACTION_CONCURRENCY ?? 2),
    ai: Number(env.AI_CONCURRENCY ?? 4),
    validation: Number(env.VALIDATION_CONCURRENCY ?? 4),
    indexing: Number(env.INDEXING_CONCURRENCY ?? 2),
  },
  semanticThreshold: Number(env.SEMANTIC_THRESHOLD ?? 0.15),
};
