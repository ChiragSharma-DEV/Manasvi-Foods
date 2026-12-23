package com.manasvifoods.canteen.service;

import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DbClient;
import java.time.Instant;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

public interface NotificationAdapter {
  void sendOrderReady(
      String tenantId, String orderId, String phone, String studentName, int tokenNo, String canteenName);
}

@Component
class ConfiguredNotificationAdapter implements NotificationAdapter {

  private static final Logger log = LoggerFactory.getLogger(ConfiguredNotificationAdapter.class);
  private final DbClient db;
  private final AppProperties props;

  ConfiguredNotificationAdapter(DbClient db, AppProperties props) {
    this.db = db;
    this.props = props;
  }

  @Override
  public void sendOrderReady(
      String tenantId, String orderId, String phone, String studentName, int tokenNo, String canteenName) {
    String provider = props.getNotificationProvider().toUpperCase();
    String msg = canteenName + ": Hi " + studentName + ", Token #" + tokenNo + " is READY for pickup!";
    try {
      db.withTenantTransaction(tenantId, jdbc -> {
        jdbc.update(
            "INSERT INTO notification_logs (id, tenant_id, order_id, channel, recipient, message, status, provider, created_at) "
                + "VALUES (?, ?, ?, 'SMS', ?, ?, 'SENT', ?, ?)",
            UUID.randomUUID().toString(), tenantId, orderId, phone, msg, provider, Instant.now().toString());
        return null;
      });
      if ("MOCK".equals(provider)) {
        log.info("[NOTIFY:MOCK] {}", msg);
      }
    } catch (Exception ex) {
      log.warn("[NOTIFY] Failed to log notification for order {}: {}", orderId, ex.getMessage());
    }
  }
}
