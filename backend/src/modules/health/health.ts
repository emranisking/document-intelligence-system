import { Controller, Get, Header, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { config } from '../../config';
import { Db } from '../../database/db';
import { Queues, QUEUES, Stage } from '../../infrastructure/queues';
import { Public, Roles } from '../auth/auth';

@SkipThrottle()
@Controller('api')
export class HealthController {
  constructor(private readonly db: Db, private readonly queues: Queues) {}

  @Public()
  @Get('health')
  async health() {
    const check = async (work: () => Promise<unknown>) => {
      try {
        await Promise.race([work(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000))]);
        return 'up';
      } catch {
        return 'down';
      }
    };
    const state = {
      database: await check(() => this.db.query('SELECT 1')),
      redis: await check(() => this.queues.ping()),
      processing: await check(() => fetch(`${config.processingUrl}/health`).then((r) => (r.ok ? r : Promise.reject()))),
    };
    if (Object.values(state).includes('down')) throw new ServiceUnavailableException(state);
    return { status: 'ok', ...state };
  }

  /** Prometheus text format: queue depth, document states and average stage duration. */
  @Roles('admin')
  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4')
  async metrics() {
    const lines: string[] = [];
    for (const stage of Object.keys(QUEUES) as Stage[]) {
      const counts = await this.queues.get(stage).getJobCounts('waiting', 'active', 'delayed', 'failed');
      for (const [state, value] of Object.entries(counts)) lines.push(`docintel_queue_jobs{queue="${stage}",state="${state}"} ${value}`);
    }
    for (const row of await this.db.query('SELECT status, count(*)::int AS n FROM documents GROUP BY status')) {
      lines.push(`docintel_documents{status="${row.status}"} ${row.n}`);
    }
    for (const row of await this.db.query(
      `SELECT stage, avg(duration_ms)::float AS ms FROM processing_history WHERE duration_ms IS NOT NULL GROUP BY stage`)) {
      lines.push(`docintel_stage_duration_ms_avg{stage="${row.stage}"} ${row.ms.toFixed(1)}`);
    }
    return lines.join('\n') + '\n';
  }
}
