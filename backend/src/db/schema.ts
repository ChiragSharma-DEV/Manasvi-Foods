import { DbClient } from './client.js';
import { runMigrations } from './migrator.js';

export async function initializeSchema(db: DbClient): Promise<void> {
  await runMigrations(db);
}
