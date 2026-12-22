import { pathToFileURL } from 'node:url';
import { nowIso } from '../utils/time.js';
import { createDbClient, DbClient, SqliteWalDbClient } from './client.js';
import { migration001 } from './migrations/001_saas_multitenant.js';
import { migration002 } from './migrations/002_rls_app_role.js';
import { migration003 } from './migrations/003_hardening_time_and_refunds.js';
import { migration004 } from './migrations/004_rls_strict_isolation.js';

export interface Migration {
  version: string;
  name: string;
  upPostgres: (tx: import('./client.js').DbExecutor) => Promise<void>;
  sqliteSql: string;
}

const MIGRATIONS: Migration[] = [migration001, migration002, migration003, migration004];

export async function runMigrations(db: DbClient): Promise<string[]> {
  const applied: string[] = [];

  if (db instanceof SqliteWalDbClient) {
    db.execRaw(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const existing = await db.query<{ version: string }>('SELECT version FROM schema_migrations');
    const appliedSet = new Set(existing.rows.map((r) => r.version));

    for (const m of MIGRATIONS) {
      if (appliedSet.has(m.version)) continue;
      await db.withTransaction(async (tx) => {
        db.execRaw(m.sqliteSql);
        await tx.execute(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)',
          [m.version, m.name, nowIso()]
        );
      });
      applied.push(m.version);
    }
    return applied;
  }

  await db.execute(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const existing = await db.query<{ version: string }>('SELECT version FROM schema_migrations');
  const appliedSet = new Set(existing.rows.map((r) => r.version));

  for (const m of MIGRATIONS) {
    if (appliedSet.has(m.version)) continue;
    await db.withTransaction(async (tx) => {
      await m.upPostgres(tx);
      await tx.execute(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)',
        [m.version, m.name, nowIso()]
      );
    });
    applied.push(m.version);
  }
  return applied;
}

async function runCli(): Promise<void> {
  const db = await createDbClient();
  try {
    const applied = await runMigrations(db);
    console.log(
      `[Migrate] Complete (${db.dialect}). Applied migrations: ${
        applied.length > 0 ? applied.join(', ') : 'none (up to date)'
      }`
    );
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error('[Migrate] Failed:', err);
    process.exit(1);
  });
}
