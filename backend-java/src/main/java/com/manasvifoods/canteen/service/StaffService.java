package com.manasvifoods.canteen.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.ThermalReceiptBuilder;
import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.db.DbDialect;
import com.manasvifoods.canteen.service.OrderService.TenantOrderConfig;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.springframework.stereotype.Service;

@Service
public class StaffService {

  private final DbClient db;
  private final OrderService orderService;
  private final RealtimeBus realtimeBus;
  private final NotificationAdapter notificationAdapter;
  private final ObjectMapper mapper;

  public StaffService(
      DbClient db,
      OrderService orderService,
      RealtimeBus realtimeBus,
      NotificationAdapter notificationAdapter,
      ObjectMapper mapper) {
    this.db = db;
    this.orderService = orderService;
    this.realtimeBus = realtimeBus;
    this.notificationAdapter = notificationAdapter;
    this.mapper = mapper;
  }

  public List<Map<String, Object>> listStaffQueue(String dateIn, String tenantIdIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    return db.withTenantTransaction(tid, jdbc -> {
      TenantOrderConfig cfg = orderService.fetchTenantOrderConfig(jdbc, tid);
      String targetDate = (dateIn != null && !dateIn.isBlank())
          ? dateIn : LocalDate.now(ZoneId.of(cfg.timezone())).toString();
      List<Map<String, Object>> orders = jdbc.queryForList(
          "SELECT * FROM orders WHERE tenant_id = ? AND token_date = ? "
              + "AND status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED') "
              + "ORDER BY CASE status WHEN 'READY' THEN 1 WHEN 'PREPARING' THEN 2 WHEN 'PAID' THEN 3 "
              + "WHEN 'COLLECTED' THEN 4 ELSE 5 END ASC, token_no ASC",
          tid, targetDate);
      if (orders.isEmpty()) {
        return List.of();
      }
      List<String> ids = orders.stream().map(o -> (String) o.get("id")).toList();
      String placeholders = String.join(", ", ids.stream().map(x -> "?").toList());
      List<Object> params = new ArrayList<>();
      params.add(tid);
      params.addAll(ids);

      Map<String, List<Map<String, Object>>> itemsByOrder = new HashMap<>();
      for (Map<String, Object> r : jdbc.queryForList(
          "SELECT * FROM order_items WHERE tenant_id = ? AND order_id IN (" + placeholders + ")",
          params.toArray())) {
        itemsByOrder.computeIfAbsent((String) r.get("order_id"), k -> new ArrayList<>())
            .add(orderService.mapOrderItemRow(r));
      }
      Map<String, List<Map<String, Object>>> couponsByOrder = new HashMap<>();
      for (Map<String, Object> r : jdbc.queryForList(
          "SELECT * FROM coupons WHERE tenant_id = ? AND order_id IN (" + placeholders + ")",
          params.toArray())) {
        couponsByOrder.computeIfAbsent((String) r.get("order_id"), k -> new ArrayList<>())
            .add(orderService.mapCouponRow(r));
      }
      Map<String, List<Map<String, Object>>> jobsByOrder = new HashMap<>();
      for (Map<String, Object> r : jdbc.queryForList(
          "SELECT * FROM print_jobs WHERE tenant_id = ? AND order_id IN (" + placeholders + ") ORDER BY created_at DESC",
          params.toArray())) {
        jobsByOrder.computeIfAbsent((String) r.get("order_id"), k -> new ArrayList<>())
            .add(orderService.mapPrintJobRow(r));
      }

      return orders.stream().map(o -> {
        String id = (String) o.get("id");
        return orderService.mapOrderRow(
            o,
            itemsByOrder.getOrDefault(id, List.of()),
            couponsByOrder.getOrDefault(id, List.of()),
            jobsByOrder.getOrDefault(id, List.of()),
            null);
      }).toList();
    });
  }

  public Map<String, Object> updateOrderStatus(String orderId, String nextStatus, String tenantIdIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    if ("COLLECTED".equals(nextStatus)) {
      return collectOrder(orderId, null, null, null, tid);
    }

    String now = Instant.now().toString();
    int updated = db.withTenantTransaction(tid, jdbc -> {
      if ("PREPARING".equals(nextStatus)) {
        return jdbc.update(
            "UPDATE orders SET status = 'PREPARING', updated_at = ? "
                + "WHERE id = ? AND tenant_id = ? AND status = 'PAID'",
            now, orderId, tid);
      }
      return jdbc.update(
          "UPDATE orders SET status = 'READY', ready_at = ?, updated_at = ? "
              + "WHERE id = ? AND tenant_id = ? AND status IN ('PAID', 'PREPARING')",
          now, now, orderId, tid);
    });

    if (updated == 0) {
      Map<String, Object> existing = orderService.getOrderById(orderId, false, tid);
      throw new AppException(
          409, "INVALID_STATUS_TRANSITION",
          "Cannot move order from " + existing.get("status") + " to " + nextStatus);
    }

    Map<String, Object> order = orderService.getOrderById(orderId, false, tid);
    Integer tokenNo = order.get("tokenNo") instanceof Number n ? n.intValue() : null;
    realtimeBus.publish("order.updated", tid, orderId, nextStatus, tokenNo);

    if ("READY".equals(nextStatus) && order.get("studentPhone") != null && tokenNo != null) {
      String canteenName = db.withTenantTransaction(
          tid, jdbc -> orderService.fetchTenantOrderConfig(jdbc, tid).name());
      String phone = String.valueOf(order.get("studentPhone"));
      String studentName = String.valueOf(order.get("studentName"));
      CompletableFuture.runAsync(() ->
          notificationAdapter.sendOrderReady(tid, orderId, phone, studentName, tokenNo, canteenName));
    }
    return order;
  }

  public Map<String, Object> collectOrder(
      String orderIdIn, String qrCode, Integer tokenNoIn, String tokenDateIn, String tenantIdIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    String targetOrderId = orderIdIn;

    if ((targetOrderId == null || targetOrderId.isBlank()) && qrCode != null && !qrCode.isBlank()) {
      String qr = qrCode.trim();
      Map<String, Object> coupon = db.withTenantTransaction(tid, jdbc -> {
        List<Map<String, Object>> rows = jdbc.queryForList(
            "SELECT order_id, type, invalidated_at FROM coupons WHERE qr_code = ? AND tenant_id = ?",
            qr, tid);
        if (rows.isEmpty()) {
          throw new AppException(404, "COUPON_NOT_FOUND", "Invalid or unknown QR code");
        }
        return rows.get(0);
      });
      if (coupon.get("invalidated_at") != null) {
        throw new AppException(
            409, "COUPON_INVALIDATED", "This coupon has been cancelled/refunded and is invalid");
      }
      if (!"COLLECT".equals(coupon.get("type"))) {
        throw new AppException(
            400, "WRONG_COUPON_TYPE",
            "This is the KITCHEN COPY (ORDER) coupon. Please scan the STUDENT COPY (COLLECT) coupon.");
      }
      targetOrderId = (String) coupon.get("order_id");
    }

    if ((targetOrderId == null || targetOrderId.isBlank()) && tokenNoIn != null) {
      targetOrderId = db.withTenantTransaction(tid, jdbc -> {
        String targetDate = (tokenDateIn != null && !tokenDateIn.isBlank())
            ? tokenDateIn
            : LocalDate.now(ZoneId.of(orderService.fetchTenantOrderConfig(jdbc, tid).timezone())).toString();
        List<Map<String, Object>> rows = jdbc.queryForList(
            "SELECT id FROM orders WHERE tenant_id = ? AND token_date = ? AND token_no = ?",
            tid, targetDate, tokenNoIn);
        if (rows.isEmpty()) {
          throw new AppException(
              404, "ORDER_NOT_FOUND", "Token #" + tokenNoIn + " not found for " + targetDate);
        }
        return (String) rows.get(0).get("id");
      });
    }

    if (targetOrderId == null || targetOrderId.isBlank()) {
      throw new AppException(400, "MISSING_IDENTIFIER", "Provide orderId, qrCode, or tokenNo");
    }

    String finalOrderId = targetOrderId;
    String now = Instant.now().toString();
    int updated = db.withTenantTransaction(tid, jdbc -> jdbc.update(
        "UPDATE orders SET status = 'COLLECTED', collected_at = ?, "
            + "instant_status = CASE WHEN requires_coupon = ? AND instant_status = 'PENDING' THEN 'DONE' ELSE instant_status END, "
            + "instant_collected_at = CASE WHEN requires_coupon = ? AND instant_status = 'PENDING' THEN ? ELSE instant_collected_at END, "
            + "updated_at = ? "
            + "WHERE id = ? AND tenant_id = ? AND (status = 'READY' OR (status = 'PAID' AND requires_coupon = ?))",
        now, orderService.dbBool(false), orderService.dbBool(false), now, now, finalOrderId, tid, orderService.dbBool(false)));

    if (updated == 0) {
      Map<String, Object> existing = orderService.getOrderById(finalOrderId, false, tid);
      String status = String.valueOf(existing.get("status"));
      if ("COLLECTED".equals(status)) {
        throw new AppException(
            409, "ALREADY_COLLECTED",
            "Token #" + (existing.get("tokenNo") != null ? existing.get("tokenNo") : "?") + " has already been collected");
      }
      if ("CANCELLED".equals(status)) {
        throw new AppException(409, "COUPON_INVALIDATED", "Order was cancelled/refunded");
      }
      throw new AppException(
          409, "ORDER_NOT_READY",
          "Order is not ready for collection (current status: " + status + ")");
    }

    Map<String, Object> collected = orderService.getOrderById(finalOrderId, false, tid);
    Integer tokenNo = collected.get("tokenNo") instanceof Number n ? n.intValue() : null;
    realtimeBus.publish("order.updated", tid, finalOrderId, "COLLECTED", tokenNo);
    return collected;
  }

  public Map<String, Object> lookupForVerification(String query, String tenantIdIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    String trimmed = query.trim();

    if (trimmed.matches("^\\d+$")) {
      int tokenNo = Integer.parseInt(trimmed);
      String orderId = db.withTenantTransaction(tid, jdbc -> {
        String today = LocalDate.now(ZoneId.of(orderService.fetchTenantOrderConfig(jdbc, tid).timezone())).toString();
        List<Map<String, Object>> rows = jdbc.queryForList(
            "SELECT id FROM orders WHERE tenant_id = ? AND token_date = ? AND token_no = ?",
            tid, today, tokenNo);
        if (rows.isEmpty()) {
          throw new AppException(404, "ORDER_NOT_FOUND", "Token #" + tokenNo + " not found for " + today);
        }
        return (String) rows.get(0).get("id");
      });
      return orderService.getOrderById(orderId, true, tid);
    }

    List<String> byQr = db.withTenantTransaction(tid, jdbc -> jdbc.queryForList(
        "SELECT order_id FROM coupons WHERE qr_code = ? AND tenant_id = ?", String.class, trimmed, tid));
    if (!byQr.isEmpty()) {
      return orderService.getOrderById(byQr.get(0), true, tid);
    }

    return orderService.getOrderById(trimmed, true, tid);
  }

  @SuppressWarnings("unchecked")
  public List<Map<String, Object>> reprintOrderCoupons(String orderId, String couponType, String tenantIdIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    Map<String, Object> order = orderService.getOrderById(orderId, false, tid);
    if (Boolean.FALSE.equals(order.get("requiresCoupon"))) {
      throw new AppException(400, "NO_COUPON_ORDER", "Instant counter-grab orders do not use printed coupons");
    }
    if (order.get("tokenNo") == null || order.get("tokenDate") == null || order.get("paidAt") == null) {
      throw new AppException(400, "ORDER_NOT_PAID", "Cannot print coupons for an unpaid order");
    }
    if ("CANCELLED".equals(order.get("status"))) {
      throw new AppException(409, "ORDER_CANCELLED", "Cannot reprint coupons for a cancelled order");
    }

    List<Map<String, Object>> coupons = (List<Map<String, Object>>) order.get("coupons");
    List<Map<String, Object>> targets = (couponType != null && !couponType.isBlank())
        ? coupons.stream().filter(c -> couponType.equals(c.get("type"))).toList()
        : coupons;
    if (targets.isEmpty()) {
      throw new AppException(404, "COUPON_NOT_FOUND", "No matching coupons found for this order");
    }

    String now = Instant.now().toString();
    List<Map<String, Object>> allItems = (List<Map<String, Object>>) order.get("items");
    List<Map<String, Object>> kitchenItems = allItems.stream()
        .filter(i -> !Boolean.TRUE.equals(i.get("isInstant")))
        .toList();
    List<Map<String, Object>> items = kitchenItems.isEmpty() ? allItems : kitchenItems;
    int gstRateBps = ((Number) order.get("gstRateBps")).intValue();
    int printSubtotal = items.stream().mapToInt(i -> ((Number) i.get("lineTotalPaise")).intValue()).sum();
    int printTax = gstRateBps > 0 ? Math.round((printSubtotal * gstRateBps) / 10000.0f) : 0;
    int printCgst = printTax / 2;
    int printSgst = printTax - printCgst;
    int printTotal = printSubtotal + printTax;

    List<Map<String, Object>> createdJobs = db.withTenantTransaction(tid, jdbc -> {
      TenantOrderConfig cfg = orderService.fetchTenantOrderConfig(jdbc, tid);
      List<String> jobIds = new ArrayList<>();
      for (Map<String, Object> c : targets) {
        String jobId = UUID.randomUUID().toString();
        String payloadJson = ThermalReceiptBuilder.buildPrintPayloadJson(
            mapper,
            cfg.name(),
            cfg.gstNumber(),
            orderId,
            String.valueOf(c.get("type")),
            String.valueOf(c.get("tokenDate")),
            ((Number) c.get("tokenNo")).intValue(),
            String.valueOf(c.get("qrCode")),
            String.valueOf(order.get("studentName")),
            (String) order.get("pickupSlotLabel"),
            items,
            printSubtotal,
            printCgst,
            printSgst,
            printTax,
            gstRateBps,
            printTotal,
            String.valueOf(order.get("paidAt")));
        if (db.getDialect() == DbDialect.POSTGRES) {
          jdbc.update(
              "INSERT INTO print_jobs (id, tenant_id, order_id, coupon_id, coupon_type, idempotency_key, "
                  + "payload_json, status, attempts, max_attempts, next_retry_at, created_at, updated_at) "
                  + "VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, 5, NOW(), NOW(), NOW())",
              jobId, tid, orderId, c.get("id"), c.get("type"),
              "reprint:" + UUID.randomUUID(), payloadJson);
        } else {
          jdbc.update(
              "INSERT INTO print_jobs (id, tenant_id, order_id, coupon_id, coupon_type, idempotency_key, "
                  + "payload_json, status, attempts, max_attempts, next_retry_at, created_at, updated_at) "
                  + "VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, 5, ?, ?, ?)",
              jobId, tid, orderId, c.get("id"), c.get("type"),
              "reprint:" + UUID.randomUUID(), payloadJson, now, now, now);
        }
        jobIds.add(jobId);
      }

      String placeholders = String.join(", ", jobIds.stream().map(x -> "?").toList());
      List<Object> params = new ArrayList<>();
      params.add(tid);
      params.addAll(jobIds);
      return jdbc.queryForList(
          "SELECT * FROM print_jobs WHERE tenant_id = ? AND id IN (" + placeholders + ")",
          params.toArray()).stream().map(orderService::mapPrintJobRow).toList();
    });

    realtimeBus.publishPrintJobUpdated(tid, orderId);
    return createdJobs;
  }

  public List<Map<String, Object>> listPrintJobs(String status, String tenantIdIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    return db.withTenantTransaction(tid, jdbc -> {
      List<Map<String, Object>> rows;
      if (status != null && !status.isBlank()) {
        rows = jdbc.queryForList(
            "SELECT * FROM print_jobs WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC LIMIT 100",
            tid, status);
      } else {
        rows = jdbc.queryForList(
            "SELECT * FROM print_jobs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100", tid);
      }
      return rows.stream().map(orderService::mapPrintJobRow).toList();
    });
  }

  public Map<String, Object> retryPrintJob(String jobId, String tenantIdIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    String now = Instant.now().toString();
    Map<String, Object> job = db.withTenantTransaction(tid, jdbc -> {
      int updated;
      if (db.getDialect() == DbDialect.POSTGRES) {
        updated = jdbc.update(
            "UPDATE print_jobs SET status = 'PENDING', attempts = 0, next_retry_at = NOW(), last_error = NULL, updated_at = NOW() "
                + "WHERE id = ? AND tenant_id = ? AND status IN ('FAILED', 'PENDING')",
            jobId, tid);
      } else {
        updated = jdbc.update(
            "UPDATE print_jobs SET status = 'PENDING', attempts = 0, next_retry_at = ?, last_error = NULL, updated_at = ? "
                + "WHERE id = ? AND tenant_id = ? AND status IN ('FAILED', 'PENDING')",
            now, now, jobId, tid);
      }
      if (updated == 0) {
        throw new AppException(404, "PRINT_JOB_NOT_FOUND", "Print job not found or not retryable");
      }
      return orderService.mapPrintJobRow(jdbc.queryForMap(
          "SELECT * FROM print_jobs WHERE id = ? AND tenant_id = ?", jobId, tid));
    });
    realtimeBus.publishPrintJobUpdated(tid, (String) job.get("orderId"));
    return job;
  }
}
