package com.manasvifoods.canteen.db;

import jakarta.annotation.PostConstruct;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.Resource;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.stereotype.Component;

@Component
public class SchemaInitializer {

  private static final Logger log = LoggerFactory.getLogger(SchemaInitializer.class);

  private static final List<String> RLS_TABLES = List.of(
      "users",
      "students",
      "student_otps",
      "audit_logs",
      "menu_items",
      "pickup_slots",
      "orders",
      "order_items",
      "payments",
      "daily_token_counters",
      "coupons",
      "print_jobs",
      "print_agents",
      "notification_logs");

  private final DbClient db;

  public SchemaInitializer(DbClient db) {
    this.db = db;
  }

  @PostConstruct
  public void initialize() throws Exception {
    if (db.getDialect() == DbDialect.SQLITE) {
      initSqlite();
    } else {
      initPostgres();
    }
  }

  private void initSqlite() throws Exception {
    db.withTransaction(jdbc -> {
      try {
        executeSqlScript(jdbc, new ClassPathResource("db/sqlite-schema.sql"));
        ensureSqliteColumn(jdbc, "menu_items", "is_instant", "INTEGER NOT NULL DEFAULT 0");
        ensureSqliteColumn(jdbc, "orders", "requires_coupon", "INTEGER NOT NULL DEFAULT 1");
        ensureSqliteColumn(jdbc, "orders", "instant_status", "TEXT NOT NULL DEFAULT 'NONE'");
        ensureSqliteColumn(jdbc, "orders", "instant_collected_at", "TEXT");
        ensureSqliteColumn(jdbc, "order_items", "is_instant", "INTEGER NOT NULL DEFAULT 0");
      } catch (Exception ex) {
        throw new IllegalStateException("SQLite schema initialization failed", ex);
      }
      Set<String> applied = new HashSet<>(
          jdbc.queryForList("SELECT version FROM schema_migrations", String.class));
      String now = Instant.now().toString();
      recordMigrationIfMissing(jdbc, applied, "001", "saas_multitenant_schema_and_rls", now);
      recordMigrationIfMissing(jdbc, applied, "002", "rls_non_superuser_app_role", now);
      recordMigrationIfMissing(jdbc, applied, "003", "hardening_timezone_and_stock_refunds", now);
      recordMigrationIfMissing(jdbc, applied, "004", "rls_strict_isolation", now);
      recordMigrationIfMissing(jdbc, applied, "005", "instant_no_coupon_orders", now);
      return null;
    });
    log.info("[Schema] SQLite schema ready");
  }

  private void initPostgres() throws Exception {
    db.withTransaction(jdbc -> {
      try {
        executeSqlScript(jdbc, new ClassPathResource("db/postgres-schema.sql"));
        jdbc.execute("ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS is_instant BOOLEAN NOT NULL DEFAULT FALSE");
        jdbc.execute("ALTER TABLE orders ADD COLUMN IF NOT EXISTS requires_coupon BOOLEAN NOT NULL DEFAULT TRUE");
        jdbc.execute("ALTER TABLE orders ADD COLUMN IF NOT EXISTS instant_status TEXT NOT NULL DEFAULT 'NONE'");
        jdbc.execute("ALTER TABLE orders ADD COLUMN IF NOT EXISTS instant_collected_at TIMESTAMPTZ");
        jdbc.execute("ALTER TABLE order_items ADD COLUMN IF NOT EXISTS is_instant BOOLEAN NOT NULL DEFAULT FALSE");
        executePostgresRlsBlock(jdbc, new ClassPathResource("db/postgres-rls.sql"));
        for (String table : RLS_TABLES) {
          jdbc.execute("ALTER TABLE " + table + " ENABLE ROW LEVEL SECURITY");
          jdbc.execute("ALTER TABLE " + table + " FORCE ROW LEVEL SECURITY");
          jdbc.execute("DROP POLICY IF EXISTS tenant_isolation ON " + table);
          jdbc.execute(
              "CREATE POLICY tenant_isolation ON " + table
                  + " USING (current_setting('app.current_tenant_id', true) = '*'"
                  + " OR tenant_id = current_setting('app.current_tenant_id', true))"
                  + " WITH CHECK (current_setting('app.current_tenant_id', true) = '*'"
                  + " OR tenant_id = current_setting('app.current_tenant_id', true))");
        }
      } catch (Exception ex) {
        throw new IllegalStateException("PostgreSQL schema initialization failed", ex);
      }
      Set<String> applied = new HashSet<>(
          jdbc.queryForList("SELECT version FROM schema_migrations", String.class));
      String now = Instant.now().toString();
      recordMigrationIfMissing(jdbc, applied, "001", "saas_multitenant_schema_and_rls", now);
      recordMigrationIfMissing(jdbc, applied, "002", "rls_non_superuser_app_role", now);
      recordMigrationIfMissing(jdbc, applied, "003", "hardening_timezone_and_stock_refunds", now);
      recordMigrationIfMissing(jdbc, applied, "004", "rls_strict_isolation", now);
      recordMigrationIfMissing(jdbc, applied, "005", "instant_no_coupon_orders", now);
      return null;
    });
    log.info("[Schema] PostgreSQL schema and strict RLS ready");
  }

  private void ensureSqliteColumn(JdbcTemplate jdbc, String table, String column, String definition) {
    List<String> existing = jdbc.query(
        "PRAGMA table_info(" + table + ")",
        (rs, rowNum) -> rs.getString("name"));
    if (!existing.contains(column)) {
      jdbc.execute("ALTER TABLE " + table + " ADD COLUMN " + column + " " + definition);
    }
  }

  private void recordMigrationIfMissing(
      JdbcTemplate jdbc, Set<String> applied, String version, String name, String now) {
    if (!applied.contains(version)) {
      jdbc.update(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
          version, name, now);
    }
  }

  private void executeSqlScript(JdbcTemplate jdbc, Resource resource) {
    jdbc.execute((ConnectionCallback<Void>) conn -> {
      ScriptUtils.executeSqlScript(conn, resource);
      return null;
    });
  }

  private void executePostgresRlsBlock(JdbcTemplate jdbc, Resource resource) throws Exception {
    try (InputStream in = resource.getInputStream()) {
      String sql = new String(in.readAllBytes(), StandardCharsets.UTF_8);
      jdbc.execute(sql);
    }
  }
}
