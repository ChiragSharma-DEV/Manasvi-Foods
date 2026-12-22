import fs from 'node:fs';
import path from 'node:path';
import { Pool, PoolClient } from 'pg';
import { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { env } from '../config/env.js';

export type DbDialect = 'postgres' | 'sqlite';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbExecutor {
  readonly dialect: DbDialect;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  execute(sql: string, params?: unknown[]): Promise<{ rowCount: number }>;
}

export interface DbClient extends DbExecutor {
  withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  withTenantTransaction<T>(tenantId: string, fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function adaptSqlForSqlite(sql: string, params: unknown[]): { sql: string; params: SQLInputValue[] } {
  const outParams: SQLInputValue[] = [];
  const adaptedSql = sql.replace(/\$(\d+)/g, (_match, idxStr) => {
    const idx = Number(idxStr) - 1;
    const val = params[idx];
    if (typeof val === 'boolean') {
      outParams.push(val ? 1 : 0);
    } else if (val === undefined) {
      outParams.push(null);
    } else {
      outParams.push(val as SQLInputValue);
    }
    return '?';
  });

  // If query had no $n placeholders, normalize params directly
  if (outParams.length === 0 && params.length > 0) {
    for (const val of params) {
      if (typeof val === 'boolean') {
        outParams.push(val ? 1 : 0);
      } else if (val === undefined) {
        outParams.push(null);
      } else {
        outParams.push(val as SQLInputValue);
      }
    }
  }

  return { sql: adaptedSql, params: outParams };
}

function returnsRows(sql: string): boolean {
  const trimmed = sql.trimStart().toUpperCase();
  return (
    trimmed.startsWith('SELECT') ||
    trimmed.startsWith('WITH') ||
    trimmed.startsWith('PRAGMA') ||
    /\bRETURNING\b/i.test(sql)
  );
}

export class PostgresDbClient implements DbClient {
  readonly dialect: DbDialect = 'postgres';
  private pool: Pool;

  constructor(connectionString: string, maxPoolSize = 25) {
    this.pool = new Pool({ connectionString, max: maxPoolSize });
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const res = await this.pool.query(sql, params);
    return {
      rows: res.rows as T[],
      rowCount: res.rowCount ?? res.rows.length,
    };
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
    const res = await this.pool.query(sql, params);
    return { rowCount: res.rowCount ?? 0 };
  }

  async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return this.withTenantTransaction('*', fn);
  }

  async withTenantTransaction<T>(tenantId: string, fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    if (!tenantId) {
      throw new Error('tenantId is required for withTenantTransaction');
    }
    const client: PoolClient = await this.pool.connect();
    const tx: DbExecutor = {
      dialect: 'postgres',
      async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> {
        const res = await client.query(sql, params);
        return {
          rows: res.rows as R[],
          rowCount: res.rowCount ?? res.rows.length,
        };
      },
      async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
        const res = await client.query(sql, params);
        return { rowCount: res.rowCount ?? 0 };
      },
    };

    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      if (tenantId !== '*') {
        try {
          await client.query('SET LOCAL ROLE manasvi_app');
        } catch (roleErr) {
          if (env.NODE_ENV === 'production') {
            throw roleErr;
          }
        }
      }
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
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

export class SqliteWalDbClient implements DbClient {
  readonly dialect: DbDialect = 'sqlite';
  private db: DatabaseSync;
  private txMutex: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    if (filePath !== ':memory:') {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const adapted = adaptSqlForSqlite(sql, params);
    const stmt = this.db.prepare(adapted.sql);
    if (returnsRows(adapted.sql)) {
      const rows = stmt.all(...adapted.params) as T[];
      return { rows, rowCount: rows.length };
    }
    const info = stmt.run(...adapted.params);
    return { rows: [], rowCount: Number(info.changes) };
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
    const adapted = adaptSqlForSqlite(sql, params);
    const stmt = this.db.prepare(adapted.sql);
    const info = stmt.run(...adapted.params);
    return { rowCount: Number(info.changes) };
  }

  async withTenantTransaction<T>(_tenantId: string, fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return this.withTransaction(fn);
  }

  async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    // Serialize in-process async transactions on the single SQLite connection;
    // cross-process contention is handled by WAL + busy_timeout + BEGIN IMMEDIATE.
    let release!: () => void;
    const prev = this.txMutex;
    this.txMutex = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;

    const tx: DbExecutor = {
      dialect: 'sqlite',
      query: (sql, params = []) => this.query(sql, params),
      execute: (sql, params = []) => this.execute(sql, params),
    };

    try {
      this.db.exec('BEGIN IMMEDIATE');
      const result = await fn(tx);
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors if not in transaction
      }
      throw err;
    } finally {
      release();
    }
  }

  execRaw(sql: string): void {
    this.db.exec(sql);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

export async function createDbClient(options?: {
  dbClient?: 'auto' | 'postgres' | 'sqlite';
  databaseUrl?: string;
  sqlitePath?: string;
}): Promise<DbClient> {
  const mode = options?.dbClient ?? env.DB_CLIENT;
  const databaseUrl = options?.databaseUrl ?? env.DATABASE_URL;
  const sqlitePath = options?.sqlitePath ?? env.SQLITE_PATH;

  if (mode === 'sqlite') {
    if (env.NODE_ENV === 'production' && !options?.dbClient) {
      throw new Error('DB_CLIENT=sqlite is forbidden in production. Configure PostgreSQL.');
    }
    return new SqliteWalDbClient(sqlitePath);
  }

  const pgClient = new PostgresDbClient(databaseUrl);
  try {
    await pgClient.query('SELECT 1');
    return pgClient;
  } catch (err) {
    await pgClient.close().catch(() => undefined);
    if (mode === 'postgres' || env.NODE_ENV === 'production') {
      throw err;
    }
    console.warn(
      `[DB] PostgreSQL unavailable (${(err as Error).message}). Falling back to SQLite WAL mode at ${sqlitePath}.`
    );
    return new SqliteWalDbClient(sqlitePath);
  }
}
