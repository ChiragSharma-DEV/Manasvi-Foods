package com.manasvifoods.canteen.db;

import com.manasvifoods.canteen.config.AppProperties;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Function;
import javax.sql.DataSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

public class DbClient {

  private final DbDialect dialect;
  private final DataSource dataSource;
  private final JdbcTemplate jdbcTemplate;
  private final TransactionTemplate txTemplate;
  private final AppProperties props;
  private final ReentrantLock sqliteLock = new ReentrantLock(true);

  public DbClient(
      DbDialect dialect,
      DataSource dataSource,
      PlatformTransactionManager txManager,
      AppProperties props) {
    this.dialect = dialect;
    this.dataSource = dataSource;
    this.jdbcTemplate = new JdbcTemplate(dataSource);
    this.txTemplate = new TransactionTemplate(txManager);
    this.txTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRED);
    this.props = props;
  }

  public DbDialect getDialect() {
    return dialect;
  }

  public JdbcTemplate jdbc() {
    return jdbcTemplate;
  }

  public DataSource getDataSource() {
    return dataSource;
  }

  public <T> T withTransaction(Function<JdbcTemplate, T> work) {
    return withTenantTransaction("*", work);
  }

  public <T> T withTenantTransaction(String tenantId, Function<JdbcTemplate, T> work) {
    if (tenantId == null || tenantId.isBlank()) {
      throw new IllegalArgumentException("tenantId is required for withTenantTransaction");
    }

    if (dialect == DbDialect.SQLITE) {
      sqliteLock.lock();
      try {
        return txTemplate.execute(status -> work.apply(jdbcTemplate));
      } finally {
        sqliteLock.unlock();
      }
    }

    return txTemplate.execute(status -> {
      jdbcTemplate.queryForObject(
          "SELECT set_config('app.current_tenant_id', ?, true)", String.class, tenantId);
      if (!"*".equals(tenantId)) {
        try {
          jdbcTemplate.execute("SET LOCAL ROLE manasvi_app");
        } catch (RuntimeException roleErr) {
          if (props.isProduction()) {
            throw roleErr;
          }
        }
      }
      return work.apply(jdbcTemplate);
    });
  }
}
