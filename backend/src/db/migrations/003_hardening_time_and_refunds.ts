import { DbExecutor } from '../client.js';

export const migration003 = {
  version: '003',
  name: 'hardening_timezone_and_stock_refunds',

  async upPostgres(tx: DbExecutor): Promise<void> {
    await tx.execute(`
      ALTER TABLE tenants ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata';
      ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS manually_unavailable BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS stock_reserved BOOLEAN NOT NULL DEFAULT TRUE;
    `);
  },

  sqliteSql: `
    ALTER TABLE tenants ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata';
    ALTER TABLE menu_items ADD COLUMN manually_unavailable INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN stock_reserved INTEGER NOT NULL DEFAULT 1;
  `,
};
