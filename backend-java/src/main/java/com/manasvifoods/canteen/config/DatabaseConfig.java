package com.manasvifoods.canteen.config;

import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.db.DbDialect;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.Statement;
import javax.sql.DataSource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.PlatformTransactionManager;

@Configuration
public class DatabaseConfig {

  private static final Logger log = LoggerFactory.getLogger(DatabaseConfig.class);

  @Bean(destroyMethod = "close")
  public HikariDataSource dataSource(AppProperties props) {
    String mode = props.getDbClient().toLowerCase();
    if ("sqlite".equals(mode)) {
      return createSqliteDataSource(props.resolveSqlitePath());
    }

    try {
      HikariDataSource pg = createPostgresDataSource(props.getDatabaseUrl());
      try (Connection conn = pg.getConnection();
          Statement st = conn.createStatement()) {
        st.execute("SELECT 1");
      }
      log.info("[DB] Connected to PostgreSQL");
      return pg;
    } catch (Exception ex) {
      if ("postgres".equals(mode) || props.isProduction()) {
        throw new IllegalStateException("PostgreSQL connection failed: " + ex.getMessage(), ex);
      }
      Path sqlitePath = props.resolveSqlitePath();
      log.warn("[DB] PostgreSQL unavailable ({}). Falling back to SQLite WAL at {}", ex.getMessage(), sqlitePath);
      return createSqliteDataSource(sqlitePath);
    }
  }

  @Bean
  public DbDialect dbDialect(HikariDataSource dataSource) {
    String jdbcUrl = dataSource.getJdbcUrl();
    return jdbcUrl != null && jdbcUrl.startsWith("jdbc:sqlite:") ? DbDialect.SQLITE : DbDialect.POSTGRES;
  }

  @Bean
  public PlatformTransactionManager transactionManager(DataSource dataSource) {
    return new DataSourceTransactionManager(dataSource);
  }

  @Bean
  public DbClient dbClient(
      DbDialect dialect,
      DataSource dataSource,
      PlatformTransactionManager txManager,
      AppProperties props) {
    return new DbClient(dialect, dataSource, txManager, props);
  }

  private HikariDataSource createPostgresDataSource(String rawUrl) {
    String url = rawUrl.trim();
    HikariConfig cfg = new HikariConfig();
    if (url.startsWith("postgresql://") || url.startsWith("postgres://")) {
      URI uri = URI.create(url.replaceFirst("^postgres://", "postgresql://"));
      String userInfo = uri.getRawUserInfo();
      if (userInfo != null && userInfo.contains(":")) {
        String[] parts = userInfo.split(":", 2);
        cfg.setUsername(URLDecoder.decode(parts[0], StandardCharsets.UTF_8));
        cfg.setPassword(URLDecoder.decode(parts[1], StandardCharsets.UTF_8));
      }
      int port = uri.getPort() > 0 ? uri.getPort() : 5432;
      String dbPath = uri.getPath() != null ? uri.getPath() : "/canteen_db";
      String query = uri.getRawQuery() != null ? "?" + uri.getRawQuery() : "";
      cfg.setJdbcUrl("jdbc:postgresql://" + uri.getHost() + ":" + port + dbPath + query);
    } else {
      cfg.setJdbcUrl(url);
    }
    cfg.setMaximumPoolSize(25);
    cfg.setConnectionTimeout(3000);
    return new HikariDataSource(cfg);
  }

  private HikariDataSource createSqliteDataSource(Path sqlitePath) {
    try {
      Path parent = sqlitePath.toAbsolutePath().getParent();
      if (parent != null) {
        Files.createDirectories(parent);
      }
    } catch (Exception ex) {
      throw new IllegalStateException("Cannot create SQLite directory: " + ex.getMessage(), ex);
    }
    HikariConfig cfg = new HikariConfig();
    cfg.setJdbcUrl("jdbc:sqlite:" + sqlitePath.toAbsolutePath());
    cfg.setMaximumPoolSize(1);
    cfg.setConnectionInitSql(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    return new HikariDataSource(cfg);
  }
}
