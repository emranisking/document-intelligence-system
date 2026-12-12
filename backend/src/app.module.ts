import { ArgumentsHost, Catch, HttpException, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, BaseExceptionFilter } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { config } from './config';
import { Db } from './database/db';
import { ProcessingClient, ProcessingFailure } from './infrastructure/processing-client';
import { Queues } from './infrastructure/queues';
import { Storage } from './infrastructure/storage';
import { AuthController, AuthGuard } from './modules/auth/auth';
import { ComparisonController } from './modules/comparison/comparison';
import { DocumentsController } from './modules/documents/documents.controller';
import { DocumentsService } from './modules/documents/documents.service';
import { HealthController } from './modules/health/health';
import { CorrectionsController } from './modules/invoices/corrections';
import { OutboxService } from './modules/processing/outbox.service';
import { PipelineService } from './modules/processing/pipeline.service';
import { RecordsService } from './modules/processing/records.service';
import { SearchController } from './modules/search/search';

/** A processing service outage is reported as 503, not as an internal error. */
@Catch(ProcessingFailure)
class ProcessingFilter extends BaseExceptionFilter {
  catch(error: ProcessingFailure, host: ArgumentsHost) {
    super.catch(new HttpException({ statusCode: 503, message: error.message, code: error.code }, 503), host);
  }
}

@Module({
  imports: [
    JwtModule.register({ secret: config.jwtSecret, signOptions: { expiresIn: '8h' } }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.RATE_LIMIT ?? 600) }]),
  ],
  // the search controller is listed before documents so /search is not read as an id
  controllers: [AuthController, SearchController, DocumentsController, CorrectionsController, ComparisonController, HealthController],
  providers: [
    Db, Storage, Queues, ProcessingClient, DocumentsService, RecordsService, OutboxService, PipelineService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: ProcessingFilter },
  ],
})
export class AppModule {}
