import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { config } from './config';

export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'] });
  app.use(helmet({ frameguard: false, contentSecurityPolicy: false }));
  app.use(cookieParser());
  app.use((request: any, response: any, next: () => void) => {
    // request id for tracing; bodies and document contents are never logged
    const id = randomUUID();
    const started = Date.now();
    response.setHeader('X-Request-Id', id);
    response.on('finish', () => {
      if (process.env.ACCESS_LOG !== 'false') {
        console.log(JSON.stringify({ id, method: request.method, path: request.path, status: response.statusCode, ms: Date.now() - started }));
      }
    });
    next();
  });
  app.enableShutdownHooks();
  return app;
}

async function bootstrap() {
  if (config.role === 'worker') {
    const context = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn', 'log'] });
    context.enableShutdownHooks();
    console.log('worker started');
    return;
  }
  const app = await createApp();
  await app.listen(config.port);
  console.log(`API listening on :${config.port} (role ${config.role})`);
}

if (require.main === module) void bootstrap();
