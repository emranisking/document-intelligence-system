import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '../config';

export const QUEUES = {
  extraction: 'document-extraction', // parsing and OCR: CPU heavy
  ai: 'document-ai', // model calls: network bound, rate limited
  validation: 'document-validation',
  indexing: 'document-indexing',
} as const;
export type Stage = keyof typeof QUEUES;

export const redisConnection = () => new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

@Injectable()
export class Queues implements OnModuleDestroy {
  private readonly connection = redisConnection();
  private readonly queues = new Map<Stage, Queue>();

  constructor() {
    this.connection.on('error', (error) => console.error('redis error', error.message));
  }

  get(stage: Stage): Queue {
    let queue = this.queues.get(stage);
    if (!queue) {
      queue = new Queue(QUEUES[stage], { connection: this.connection, prefix: config.queuePrefix });
      this.queues.set(stage, queue);
    }
    return queue;
  }

  /** The job id makes publishing idempotent: one job per document, stage and processing version. */
  async publish(stage: Stage, documentId: string, version: number) {
    await this.get(stage).add(
      stage,
      { documentId, version },
      {
        jobId: `${documentId}_${stage}_v${version}`,
        attempts: config.jobAttempts,
        backoff: { type: 'exponential', delay: config.jobBackoffMs },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    );
  }

  ping() {
    return this.connection.ping();
  }

  async onModuleDestroy() {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
    this.connection.disconnect();
  }
}
