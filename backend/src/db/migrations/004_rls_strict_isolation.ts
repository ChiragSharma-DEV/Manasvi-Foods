import { Migration } from '../migrator.js';

const RLS_TABLES = [
  'users',
  'students',
  'student_otps',
  'audit_logs',
  'menu_items',
  'pickup_slots',
  'orders',
  'order_items',
  'payments',
  'daily_token_counters',
  'coupons',
  'print_jobs',
  'print_agents',
  'notification_logs',
];

export const migration004: Migration = {
  version: '004',
  name: 'rls_strict_isolation',
  async upPostgres(tx) {
    // Fail closed when app.current_tenant_id is unset or empty; only explicit '*' allows system-wide transactions
    for (const tbl of RLS_TABLES) {
      await tx.execute(`
        DROP POLICY IF EXISTS tenant_isolation ON ${tbl};
        CREATE POLICY tenant_isolation ON ${tbl}
          USING (
            current_setting('app.current_tenant_id', true) = '*'
            OR tenant_id = current_setting('app.current_tenant_id', true)
          )
          WITH CHECK (
            current_setting('app.current_tenant_id', true) = '*'
            OR tenant_id = current_setting('app.current_tenant_id', true)
          );
      `);
    }
  },
  sqliteSql: '-- Strict Postgres RLS policies applied via upPostgres',
};
