import { DbExecutor } from '../client.js';

export const migration002 = {
  version: '002',
  name: 'rls_non_superuser_app_role',

  async upPostgres(tx: DbExecutor): Promise<void> {
    await tx.execute(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'manasvi_app') THEN
          CREATE ROLE manasvi_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
      END$$;
      GRANT USAGE ON SCHEMA public TO manasvi_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO manasvi_app;
    `);
  },

  sqliteSql: `SELECT 1;`,
};
