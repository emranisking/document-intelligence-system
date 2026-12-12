import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { config } from '../../config';
import { Db, Query } from '../../database/db';
import { Queues, Stage } from '../../infrastructure/queues';

export const enqueue = (q: Query, stage: Stage, documentId: string, version: number) =>
  q('INSERT INTO outbox_events (queue, document_id, version) VALUES ($1,$2,$3)', [stage, documentId, version]);

/** Transactional outbox publisher: an event is marked published only after Redis accepted the job. */
@Injectable()
export class OutboxService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy: Promise<void> | null = null;

  constructor(private readonly db: Db, private readonly queues: Queues) {}

  onModuleInit() {
    if (config.role === 'api') return;
    this.timer = setInterval(() => {
      this.busy ??= this.flush()
        .catch((error) => console.error('outbox publish failed', error.message))
        .finally(() => (this.busy = null));
    }, 300);
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.busy;
  }

  async flush() {
    await this.db.transaction(async (q) => {
      const events = await q(
        `SELECT * FROM outbox_events WHERE published_at IS NULL ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`,
      );
      for (const event of events) {
        await this.queues.publish(event.queue, event.document_id, event.version);
        await q('UPDATE outbox_events SET published_at=now() WHERE id=$1', [event.id]);
      }
    });
  }
}
