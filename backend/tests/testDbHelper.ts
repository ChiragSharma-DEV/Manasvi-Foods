import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { createDbClient, DbClient } from '../src/db/client.js';
import { initializeSchema } from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';
import {
  PostgresPrintQueueStore,
  PrintQueueStore,
  SqlitePrintQueueStore,
} from '../../print-agent/src/db.js';

export interface TestDbContext {
  db: DbClient;
  dialect: 'postgres' | 'sqlite';
  createPrintStore: () => PrintQueueStore;
  cleanup: () => Promise<void>;
}

let testDbInitialized = false;

async function ensurePostgresTestDatabase(baseUrl: string): Promise<string> {
  if (process.env.TEST_DATABASE_URL) {
    return process.env.TEST_DATABASE_URL;
  }
  const url = new URL(baseUrl);
  const testDbName = 'manasvi_test_db';
  const adminUrl = new URL(baseUrl);
  adminUrl.pathname = '/postgres';

  if (!testDbInitialized) {
    const adminPool = new Pool({ connectionString: adminUrl.toString() });
    try {
      const exists = await adminPool.query('SELECT 1 FROM pg_database WHERE datname = $1', [testDbName]);
      if (exists.rowCount === 0) {
        await adminPool.query(`CREATE DATABASE ${testDbName}`);
      }
      testDbInitialized = true;
    } finally {
      await adminPool.end();
    }
  }

  url.pathname = `/${testDbName}`;
  return url.toString();
}

export async function createTestDbContext(prefix = 'manasvi-test-'): Promise<TestDbContext> {
  const mode = (process.env.TEST_DB_CLIENT ?? process.env.DB_CLIENT ?? 'auto') as
    | 'auto'
    | 'postgres'
    | 'sqlite';
  const baseDatabaseUrl =
    process.env.DATABASE_URL ?? 'postgresql://canteen:canteen_secret@localhost:5432/canteen_db';

  if (mode === 'postgres' || mode === 'auto') {
    try {
      const databaseUrl = await ensurePostgresTestDatabase(baseDatabaseUrl);
      const db = await createDbClient({ dbClient: 'postgres', databaseUrl });
      await initializeSchema(db);
      await db.execute(
        'TRUNCATE TABLE notification_logs, student_otps, students, audit_logs, refresh_tokens, print_jobs, coupons, payments, order_items, orders, pickup_slots, daily_token_counters, menu_items, print_agents, users, tenants RESTART IDENTITY CASCADE'
      );
      await seedDatabase(db);
      return {
        db,
        dialect: 'postgres',
        createPrintStore: () => new PostgresPrintQueueStore(databaseUrl),
        cleanup: async () => {
          await db.close();
        },
      };
    } catch (err) {
      if (mode === 'postgres') {
        throw err;
      }
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dbPath = path.join(tmpDir, 'test.db');
  const db = await createDbClient({ dbClient: 'sqlite', sqlitePath: dbPath });
  await initializeSchema(db);
  await seedDatabase(db);

  return {
    db,
    dialect: 'sqlite',
    createPrintStore: () => new SqlitePrintQueueStore(dbPath),
    cleanup: async () => {
      await db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}
