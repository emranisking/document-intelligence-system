import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as fs from 'fs';
import * as path from 'path';
import { Pool, PoolClient, types } from 'pg';
import { config } from '../config';

types.setTypeParser(1082, (value) => value); // keep DATE as yyyy-mm-dd, no timezone shifts

export type Query = <T = any>(text: string, params?: unknown[]) => Promise<T[]>;

@Injectable()
export class Db implements OnModuleInit, OnModuleDestroy {
  private readonly pool = new Pool({ connectionString: config.databaseUrl, max: 20 });

  async onModuleInit() {
    this.pool.on('error', (error) => console.error('database pool error', error.message));
    await this.migrate();
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  query: Query = async (text, params) => (await this.pool.query(text, params as any[])).rows;

  async transaction<T>(work: (query: Query, client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(async (text, params) => (await client.query(text, params as any[])).rows, client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async migrate() {
    await this.transaction(async (q) => {
      await q('SELECT pg_advisory_xact_lock(815001)'); // API and worker may start together
      await q('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
      const dir = path.join(__dirname, 'migrations');
      for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
        if ((await q('SELECT 1 FROM schema_migrations WHERE name = $1', [name])).length) continue;
        await q(fs.readFileSync(path.join(dir, name), 'utf8'));
        await q('INSERT INTO schema_migrations VALUES ($1)', [name]);
      }
      const [tenant] = await q(
        `INSERT INTO tenants (name) VALUES ('default') ON CONFLICT (name) DO UPDATE SET name = excluded.name RETURNING id`,
      );
      await q(
        `INSERT INTO users (tenant_id, email, password_hash, role) VALUES ($1, $2, $3, 'admin') ON CONFLICT (email) DO NOTHING`,
        [tenant.id, config.adminEmail.toLowerCase(), await bcrypt.hash(config.adminPassword, 12)],
      );
    });
  }
}
