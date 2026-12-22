import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { DatabaseSync } from 'node:sqlite';
import { printEnv } from './config.js';

export interface PrintJobRecord {
  id: string;
  tenant_id?: string;
  order_id: string;
  coupon_id: string;
  coupon_type: 'ORDER' | 'COLLECT';
  payload_json: string;
  status: 'PENDING' | 'PRINTING' | 'DONE' | 'FAILED';
  attempts: number;
  max_attempts: number;
  next_retry_at: string;
}

export interface PrintQueueStore {
  readonly dialect: 'postgres' | 'sqlite';
  claimNextJob(tenantId?: string): Promise<PrintJobRecord | null>;
  markDone(jobId: string, couponId: string): Promise<void>;
  markRetryOrFailed(job: PrintJobRecord, errorMessage: string, baseBackoffMs: number): Promise<'PENDING' | 'FAILED'>;
  recoverStuckJobs(staleMs?: number): Promise<number>;
  recordHeartbeat?(apiKey: string): Promise<string | null>;
  close(): Promise<void>;
}

export class PostgresPrintQueueStore implements PrintQueueStore {
  readonly dialect = 'postgres' as const;
  private pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl });
  }

  async claimNextJob(tenantId?: string): Promise<PrintJobRecord | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId || '*']);
      const tenantFilter = tenantId ? ' AND tenant_id = $1' : '';
      const params = tenantId ? [tenantId] : [];
      const selectRes = await client.query<PrintJobRecord>(
        `SELECT id, tenant_id, order_id, coupon_id, coupon_type, payload_json, status, attempts, max_attempts, next_retry_at
         FROM print_jobs
         WHERE status = 'PENDING' AND next_retry_at <= NOW()${tenantFilter}
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1`,
        params
      );

      if (selectRes.rows.length === 0) {
        await client.query('COMMIT');
        return null;
      }

      const job = selectRes.rows[0];
      const updated = await client.query<PrintJobRecord>(
        `UPDATE print_jobs
         SET status = 'PRINTING', updated_at = NOW()
         WHERE id = $1
         RETURNING id, tenant_id, order_id, coupon_id, coupon_type, payload_json, status, attempts, max_attempts, next_retry_at`,
        [job.id]
      );

      await client.query('COMMIT');
      return updated.rows[0] ?? null;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async markDone(jobId: string, couponId: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', '*', true)`);
      await client.query(
        `UPDATE print_jobs
         SET status = 'DONE', printed_at = NOW(), updated_at = NOW(), last_error = NULL
         WHERE id = $1`,
        [jobId]
      );
      await client.query(
        `UPDATE coupons
         SET printed_at = COALESCE(printed_at, NOW())
         WHERE id = $1`,
        [couponId]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async markRetryOrFailed(
    job: PrintJobRecord,
    errorMessage: string,
    baseBackoffMs: number
  ): Promise<'PENDING' | 'FAILED'> {
    const client = await this.pool.connect();
    const nextAttempts = job.attempts + 1;
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [job.tenant_id || '*']);
      if (nextAttempts >= job.max_attempts) {
        await client.query(
          `UPDATE print_jobs
           SET status = 'FAILED', attempts = $1, last_error = $2, updated_at = NOW()
           WHERE id = $3`,
          [nextAttempts, errorMessage, job.id]
        );
        await client.query('COMMIT');
        return 'FAILED';
      }

      const delayMs = baseBackoffMs * Math.pow(2, job.attempts);
      await client.query(
        `UPDATE print_jobs
         SET status = 'PENDING', attempts = $1, next_retry_at = NOW() + ($2 * INTERVAL '1 millisecond'), last_error = $3, updated_at = NOW()
         WHERE id = $4`,
        [nextAttempts, delayMs, errorMessage, job.id]
      );
      await client.query('COMMIT');
      return 'PENDING';
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recoverStuckJobs(staleMs = 60000): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', '*', true)`);
      const res = await client.query(
        `UPDATE print_jobs
         SET status = 'PENDING', updated_at = NOW()
         WHERE status = 'PRINTING' AND updated_at < NOW() - ($1 * INTERVAL '1 millisecond')`,
        [staleMs]
      );
      await client.query('COMMIT');
      return res.rowCount ?? 0;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordHeartbeat(apiKey: string): Promise<string | null> {
    const hash = crypto.createHash('sha256').update(apiKey.trim()).digest('hex');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', '*', true)`);
      const res = await client.query<{ tenant_id: string }>(
        `UPDATE print_agents
         SET last_heartbeat_at = NOW(), last_status = 'ONLINE'
         WHERE api_key_hash = $1 AND is_active = TRUE
         RETURNING tenant_id`,
        [hash]
      );
      await client.query('COMMIT');
      return res.rows[0]?.tenant_id ?? null;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export class SqlitePrintQueueStore implements PrintQueueStore {
  readonly dialect = 'sqlite' as const;
  private db: DatabaseSync;

  constructor(sqlitePath: string) {
    fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
    this.db = new DatabaseSync(sqlitePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  async claimNextJob(tenantId?: string): Promise<PrintJobRecord | null> {
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = (tenantId
        ? this.db
            .prepare(
              `SELECT id, tenant_id, order_id, coupon_id, coupon_type, payload_json, status, attempts, max_attempts, next_retry_at
               FROM print_jobs
               WHERE status = 'PENDING' AND next_retry_at <= ? AND tenant_id = ?
               ORDER BY created_at ASC
               LIMIT 1`
            )
            .get(now, tenantId)
        : this.db
            .prepare(
              `SELECT id, tenant_id, order_id, coupon_id, coupon_type, payload_json, status, attempts, max_attempts, next_retry_at
               FROM print_jobs
               WHERE status = 'PENDING' AND next_retry_at <= ?
               ORDER BY created_at ASC
               LIMIT 1`
            )
            .get(now)) as PrintJobRecord | undefined;

      if (!row) {
        this.db.exec('COMMIT');
        return null;
      }

      const updateRes = this.db
        .prepare(
          `UPDATE print_jobs
           SET status = 'PRINTING', updated_at = ?
           WHERE id = ? AND status = 'PENDING'`
        )
        .run(now, row.id);

      this.db.exec('COMMIT');
      if (Number(updateRes.changes) === 0) return null;
      return { ...row, status: 'PRINTING' };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  async markDone(jobId: string, couponId: string): Promise<void> {
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `UPDATE print_jobs
           SET status = 'DONE', printed_at = ?, updated_at = ?, last_error = NULL
           WHERE id = ?`
        )
        .run(now, now, jobId);
      this.db
        .prepare(
          `UPDATE coupons
           SET printed_at = COALESCE(printed_at, ?)
           WHERE id = ?`
        )
        .run(now, couponId);
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  async markRetryOrFailed(
    job: PrintJobRecord,
    errorMessage: string,
    baseBackoffMs: number
  ): Promise<'PENDING' | 'FAILED'> {
    const now = new Date().toISOString();
    const nextAttempts = Number(job.attempts) + 1;

    if (nextAttempts >= Number(job.max_attempts)) {
      this.db
        .prepare(
          `UPDATE print_jobs
           SET status = 'FAILED', attempts = ?, last_error = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(nextAttempts, errorMessage, now, job.id);
      return 'FAILED';
    }

    const delayMs = baseBackoffMs * Math.pow(2, Number(job.attempts));
    const nextRetry = new Date(Date.now() + delayMs).toISOString();
    this.db
      .prepare(
        `UPDATE print_jobs
         SET status = 'PENDING', attempts = ?, next_retry_at = ?, last_error = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nextAttempts, nextRetry, errorMessage, now, job.id);
    return 'PENDING';
  }

  async recoverStuckJobs(staleMs = 60000): Promise<number> {
    const cutoff = new Date(Date.now() - staleMs).toISOString();
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE print_jobs
         SET status = 'PENDING', updated_at = ?
         WHERE status = 'PRINTING' AND updated_at < ?`
      )
      .run(now, cutoff);
    return Number(res.changes);
  }

  async recordHeartbeat(apiKey: string): Promise<string | null> {
    const hash = crypto.createHash('sha256').update(apiKey.trim()).digest('hex');
    const row = this.db
      .prepare('SELECT tenant_id FROM print_agents WHERE api_key_hash = ? AND is_active = 1')
      .get(hash) as { tenant_id: string } | undefined;
    if (!row) return null;
    this.db
      .prepare("UPDATE print_agents SET last_heartbeat_at = datetime('now'), last_status = 'ONLINE' WHERE api_key_hash = ?")
      .run(hash);
    return row.tenant_id;
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

export async function createPrintQueueStore(): Promise<PrintQueueStore> {
  if (printEnv.DB_CLIENT === 'sqlite') {
    return new SqlitePrintQueueStore(printEnv.SQLITE_PATH);
  }

  const pgStore = new PostgresPrintQueueStore(printEnv.DATABASE_URL);
  try {
    await pgStore.recoverStuckJobs();
    return pgStore;
  } catch (err) {
    await pgStore.close().catch(() => undefined);
    if (printEnv.DB_CLIENT === 'postgres') {
      throw err;
    }
    console.warn(
      `[PrintAgent] PostgreSQL unavailable (${(err as Error).message}). Using SQLite WAL at ${printEnv.SQLITE_PATH}.`
    );
    return new SqlitePrintQueueStore(printEnv.SQLITE_PATH);
  }
}
