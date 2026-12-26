package com.manasvifoods.canteen.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.common.ThermalReceiptBuilder;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.db.DbDialect;
import com.manasvifoods.canteen.service.OrderService.OrderItemInput;
import com.manasvifoods.canteen.service.OrderService.OrderTotals;
import com.manasvifoods.canteen.service.OrderService.TenantOrderConfig;
import com.manasvifoods.canteen.service.PaymentAdapter.RefundResult;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

@Service
public class OrderFulfillmentService {

  private record AutoRefundTask(
      String reason, String auditAction, String gatewayPaymentId, int amountPaise) {}

  private record ConfirmTxResult(
      String tenantId,
      String orderId,
      boolean alreadyConfirmed,
      Integer tokenNo,
      AutoRefundTask autoRefund) {}

  private record CancelTxResult(
      boolean alreadyCancelled,
      boolean needsGatewayRefund,
      String gatewayPaymentId,
      int amountPaise) {}

  private final DbClient db;
  private final AppProperties props;
  private final OrderService orderService;
  private final PaymentAdapter paymentAdapter;
  private final AuditService auditService;
  private final RealtimeBus realtimeBus;
  private final ObjectMapper mapper;

  public OrderFulfillmentService(
      DbClient db,
      AppProperties props,
      OrderService orderService,
      PaymentAdapter paymentAdapter,
      AuditService auditService,
      RealtimeBus realtimeBus,
      ObjectMapper mapper) {
    this.db = db;
    this.props = props;
    this.orderService = orderService;
    this.paymentAdapter = paymentAdapter;
    this.auditService = auditService;
    this.realtimeBus = realtimeBus;
    this.mapper = mapper;
  }

  public int allocateNextDailyToken(JdbcTemplate jdbc, String tenantId, String tokenDate) {
    if (db.getDialect() == DbDialect.POSTGRES) {
      jdbc.update(
          "INSERT INTO daily_token_counters (tenant_id, token_date, last_token_no) "
              + "VALUES (?, ?, 0) ON CONFLICT (tenant_id, token_date) DO NOTHING",
          tenantId, tokenDate);
      Integer current = jdbc.queryForObject(
          "SELECT last_token_no FROM daily_token_counters WHERE tenant_id = ? AND token_date = ? FOR UPDATE",
          Integer.class, tenantId, tokenDate);
      int next = (current != null ? current : 0) + 1;
      jdbc.update(
          "UPDATE daily_token_counters SET last_token_no = ? WHERE tenant_id = ? AND token_date = ?",
          next, tenantId, tokenDate);
      return next;
    }

    jdbc.update(
        "INSERT OR IGNORE INTO daily_token_counters (tenant_id, token_date, last_token_no) VALUES (?, ?, 0)",
        tenantId, tokenDate);
    jdbc.update(
        "UPDATE daily_token_counters SET last_token_no = last_token_no + 1 WHERE tenant_id = ? AND token_date = ?",
        tenantId, tokenDate);
    Integer next = jdbc.queryForObject(
        "SELECT last_token_no FROM daily_token_counters WHERE tenant_id = ? AND token_date = ?",
        Integer.class, tenantId, tokenDate);
    return next != null ? next : 1;
  }

  public Integer finalizePaidOrderInTx(
      JdbcTemplate jdbc,
      String tenantId,
      String orderId,
      String studentName,
      String pickupSlotLabel,
      int subtotalPaise,
      int cgstPaise,
      int sgstPaise,
      int taxPaise,
      int gstRateBps,
      int totalPaise,
      String now,
      String tokenDateOverride,
      boolean requiresCoupon) {
    TenantOrderConfig cfg = orderService.fetchTenantOrderConfig(jdbc, tenantId);
    String tokenDate = (tokenDateOverride != null && !tokenDateOverride.isBlank())
        ? tokenDateOverride
        : LocalDate.now(ZoneId.of(cfg.timezone())).toString();

    if (!requiresCoupon) {
      // Instant counter-grab order (Samosa / Poha / Kachori): no token, no coupon, no print job.
      jdbc.update(
          "UPDATE orders SET status = 'PAID', token_date = ?, token_no = NULL, paid_at = ?, "
              + "estimated_ready_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ?",
          tokenDate, now, now, orderId, tenantId);
      return null;
    }

    int tokenNo = allocateNextDailyToken(jdbc, tenantId, tokenDate);

    Integer active = jdbc.queryForObject(
        "SELECT COUNT(*) FROM orders WHERE tenant_id = ? AND token_date = ? AND status IN ('PAID', 'PREPARING')",
        Integer.class, tenantId, tokenDate);
    int waitMin = orderService.calculateWaitMinutes(active != null ? active : 0, cfg.avgPrepMinutes());
    String estReadyAt = Instant.now().plusSeconds(waitMin * 60L).toString();

    jdbc.update(
        "UPDATE orders SET status = 'PAID', token_date = ?, token_no = ?, paid_at = ?, "
            + "estimated_ready_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
        tokenDate, tokenNo, now, estReadyAt, now, orderId, tenantId);

    List<Map<String, Object>> allItems = jdbc.queryForList(
        "SELECT * FROM order_items WHERE order_id = ? AND tenant_id = ? ORDER BY id ASC",
        orderId, tenantId).stream().map(orderService::mapOrderItemRow).toList();
    // For mixed orders, print only kitchen-prepared items on the kitchen/collect coupons.
    List<Map<String, Object>> couponItems = allItems.stream()
        .filter(i -> !Boolean.TRUE.equals(i.get("isInstant")))
        .toList();
    if (couponItems.isEmpty()) {
      couponItems = allItems;
    }
    int couponSubtotalPaise = couponItems.stream()
        .mapToInt(i -> ((Number) i.get("lineTotalPaise")).intValue())
        .sum();
    int couponTaxPaise = gstRateBps > 0 ? Math.round((couponSubtotalPaise * gstRateBps) / 10000.0f) : 0;
    int couponCgstPaise = couponTaxPaise / 2;
    int couponSgstPaise = couponTaxPaise - couponCgstPaise;
    int couponTotalPaise = couponSubtotalPaise + couponTaxPaise;

    for (String couponType : List.of("ORDER", "COLLECT")) {
      String couponId = UUID.randomUUID().toString();
      String qrCode = CryptoUtils.generateQrCode(
          orderId, tokenDate, tokenNo, couponType, props.getQrHmacSecret());
      jdbc.update(
          "INSERT INTO coupons (id, tenant_id, order_id, type, token_date, token_no, qr_code, created_at) "
              + "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          couponId, tenantId, orderId, couponType, tokenDate, tokenNo, qrCode, now);

      String payloadJson = ThermalReceiptBuilder.buildPrintPayloadJson(
          mapper, cfg.name(), cfg.gstNumber(), orderId, couponType, tokenDate, tokenNo, qrCode,
          studentName, pickupSlotLabel, couponItems, couponSubtotalPaise, couponCgstPaise,
          couponSgstPaise, couponTaxPaise, gstRateBps, couponTotalPaise, now);

      if (db.getDialect() == DbDialect.POSTGRES) {
        jdbc.update(
            "INSERT INTO print_jobs (id, tenant_id, order_id, coupon_id, coupon_type, idempotency_key, "
                + "payload_json, status, attempts, max_attempts, next_retry_at, created_at, updated_at) "
                + "VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, 5, NOW(), NOW(), NOW())",
            UUID.randomUUID().toString(), tenantId, orderId, couponId, couponType,
            "initial:" + couponId, payloadJson);
      } else {
        jdbc.update(
            "INSERT INTO print_jobs (id, tenant_id, order_id, coupon_id, coupon_type, idempotency_key, "
                + "payload_json, status, attempts, max_attempts, next_retry_at, created_at, updated_at) "
                + "VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, 5, ?, ?, ?)",
            UUID.randomUUID().toString(), tenantId, orderId, couponId, couponType,
            "initial:" + couponId, payloadJson, now, now, now);
      }
    }

    return tokenNo;
  }

  public Map<String, Object> createCashOrder(
      String tenantIdIn,
      String studentNameIn,
      String studentPhone,
      String pickupSlotId,
      List<OrderItemInput> items,
      String staffUsername,
      String tokenDateOverride) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    String orderId = UUID.randomUUID().toString();
    String now = Instant.now().toString();
    String studentName = (studentNameIn != null && !studentNameIn.trim().isEmpty())
        ? studentNameIn.trim() : "Walk-in Student";

    Integer tokenNo = db.withTenantTransaction(tid, jdbc -> {
      OrderTotals totals = orderService.insertValidatedOrderInTx(
          jdbc, tid, orderId, null, studentName, studentPhone, pickupSlotId, items, now);
      String rawPayload;
      try {
        rawPayload = mapper.writeValueAsString(Map.of("method", "CASH", "collectedBy", staffUsername));
      } catch (Exception ex) {
        rawPayload = "{\"method\":\"CASH\"}";
      }
      jdbc.update(
          "INSERT INTO payments (id, tenant_id, order_id, provider, gateway_order_id, gateway_payment_id, "
              + "amount_paise, currency, status, raw_payload, created_at, updated_at) "
              + "VALUES (?, ?, ?, 'CASH', ?, ?, ?, 'INR', 'CAPTURED', ?, ?, ?)",
          UUID.randomUUID().toString(), tid, orderId, "cash_ord_" + orderId, "cash_pay_" + orderId,
          totals.totalPaise(), rawPayload, now, now);

      return finalizePaidOrderInTx(
          jdbc, tid, orderId, studentName, totals.pickupSlotLabel(),
          totals.subtotalPaise(), totals.cgstPaise(), totals.sgstPaise(), totals.taxPaise(),
          totals.gstRateBps(), totals.totalPaise(), now, tokenDateOverride, totals.requiresCoupon());
    });

    Map<String, Object> order = orderService.getOrderById(orderId, true, tid);
    realtimeBus.publish("order.confirmed", tid, orderId, "PAID", tokenNo);
    realtimeBus.publishMenuUpdated(tid);
    return order;
  }

  public Map<String, Object> confirmPayment(
      String tenantIdFilter,
      String gatewayOrderId,
      String gatewayPaymentId,
      Integer amountPaise,
      String rawPayload,
      String tokenDateOverride) {
    ConfirmTxResult txRes = db.withTransaction(jdbc -> {
      String lockSuffix = db.getDialect() == DbDialect.POSTGRES ? " FOR UPDATE OF p, o" : "";
      List<Object> params = new ArrayList<>();
      params.add(gatewayOrderId);
      String tenantSql = "";
      if (tenantIdFilter != null && !tenantIdFilter.isBlank()) {
        tenantSql = " AND p.tenant_id = ?";
        params.add(tenantIdFilter);
      }

      List<Map<String, Object>> lookup = jdbc.queryForList(
          "SELECT p.id AS payment_id, p.tenant_id, p.order_id, p.provider, p.amount_paise, "
              + "p.status AS payment_status, p.gateway_payment_id, o.status AS order_status, "
              + "o.requires_coupon, o.refund_status, o.stock_reserved, o.student_name, o.pickup_slot_label, "
              + "o.subtotal_paise, o.cgst_paise, o.sgst_paise, o.tax_paise, o.gst_rate_bps, o.total_paise "
              + "FROM payments p JOIN orders o ON o.id = p.order_id "
              + "WHERE p.gateway_order_id = ?" + tenantSql + lockSuffix,
          params.toArray());

      if (lookup.isEmpty()) {
        throw new AppException(404, "PAYMENT_ORDER_NOT_FOUND", "Payment order not found");
      }
      Map<String, Object> row = lookup.get(0);
      String tid = (String) row.get("tenant_id");
      String orderId = (String) row.get("order_id");
      String paymentId = (String) row.get("payment_id");
      int expectedAmt = ((Number) row.get("amount_paise")).intValue();
      String payStatus = (String) row.get("payment_status");
      String orderStatus = (String) row.get("order_status");
      String refundStatus = row.get("refund_status") != null ? (String) row.get("refund_status") : "NONE";

      List<Map<String, Object>> existingByPay = jdbc.queryForList(
          "SELECT order_id FROM payments WHERE gateway_payment_id = ?", gatewayPaymentId);
      if (!existingByPay.isEmpty() && !orderId.equals(existingByPay.get(0).get("order_id"))) {
        throw new AppException(409, "DUPLICATE_PAYMENT_ID", "Payment ID already linked to a different order");
      }

      if (amountPaise != null && amountPaise != expectedAmt) {
        throw new AppException(
            400, "AMOUNT_MISMATCH",
            "Paid amount (" + amountPaise + ") does not match order amount (" + expectedAmt + ")");
      }

      String now = Instant.now().toString();

      // Case (a): Late payment on already CANCELLED order -> idempotent auto-refund
      if ("CANCELLED".equals(orderStatus)) {
        if ("REFUNDED".equals(refundStatus) || "PENDING".equals(refundStatus) || "REFUNDED".equals(payStatus)) {
          return new ConfirmTxResult(tid, orderId, true, null, null);
        }
        int locked = jdbc.update(
            "UPDATE orders SET refund_status = 'PENDING', refund_amount_paise = ?, updated_at = ? "
                + "WHERE id = ? AND tenant_id = ? AND refund_status IN ('NONE', 'FAILED')",
            expectedAmt, now, orderId, tid);
        if (locked == 0) {
          return new ConfirmTxResult(tid, orderId, true, null, null);
        }
        jdbc.update(
            "UPDATE payments SET status = 'CAPTURED', gateway_payment_id = ?, raw_payload = ?, updated_at = ? WHERE id = ?",
            gatewayPaymentId, rawPayload, now, paymentId);
        return new ConfirmTxResult(
            tid, orderId, false, null,
            new AutoRefundTask(
                "Late payment captured after order expired or cancelled",
                "PAYMENT_LATE_AUTO_REFUND",
                gatewayPaymentId,
                expectedAmt));
      }

      if ("CAPTURED".equals(payStatus) || !"PENDING_PAYMENT".equals(orderStatus)) {
        return new ConfirmTxResult(tid, orderId, true, null, null);
      }

      // Case (b): Check if any item was manually marked unavailable before payment capture
      String stockLock = db.getDialect() == DbDialect.POSTGRES ? " FOR UPDATE OF m" : "";
      List<Map<String, Object>> orderItems = jdbc.queryForList(
          "SELECT oi.menu_item_id, oi.item_name, oi.quantity, m.is_available, m.manually_unavailable, m.remaining_stock "
              + "FROM order_items oi JOIN menu_items m ON m.id = oi.menu_item_id AND m.tenant_id = oi.tenant_id "
              + "WHERE oi.order_id = ? AND oi.tenant_id = ? ORDER BY oi.menu_item_id ASC" + stockLock,
          orderId, tid);
      boolean isReserved = orderService.toBool(row.get("stock_reserved"));
      List<String> soldOutItems = new ArrayList<>();
      for (Map<String, Object> item : orderItems) {
        if (orderService.toBool(item.get("manually_unavailable"))) {
          soldOutItems.add(String.valueOf(item.get("item_name")));
        } else if (!isReserved) {
          Number rem = (Number) item.get("remaining_stock");
          int qty = ((Number) item.get("quantity")).intValue();
          if (!orderService.toBool(item.get("is_available")) || (rem != null && rem.intValue() < qty)) {
            soldOutItems.add(String.valueOf(item.get("item_name")));
          }
        }
      }

      if (!soldOutItems.isEmpty()) {
        jdbc.update(
            "UPDATE payments SET status = 'CAPTURED', gateway_payment_id = ?, raw_payload = ?, updated_at = ? WHERE id = ?",
            gatewayPaymentId, rawPayload, now, paymentId);
        String reason = "Item sold out before payment captured (" + String.join(", ", soldOutItems) + ")";
        if (isReserved) {
          orderService.releaseOrderInventoryInTx(jdbc, tid, orderId, now);
        }
        int locked = jdbc.update(
            "UPDATE orders SET status = 'CANCELLED', cancelled_at = ?, cancel_reason = ?, "
                + "refund_status = 'PENDING', refund_amount_paise = ?, updated_at = ? "
                + "WHERE id = ? AND tenant_id = ? AND refund_status IN ('NONE', 'FAILED')",
            now, reason, expectedAmt, now, orderId, tid);
        if (locked == 0) {
          return new ConfirmTxResult(tid, orderId, true, null, null);
        }
        jdbc.update(
            "UPDATE coupons SET invalidated_at = COALESCE(invalidated_at, ?) WHERE order_id = ? AND tenant_id = ?",
            now, orderId, tid);
        return new ConfirmTxResult(
            tid, orderId, false, null,
            new AutoRefundTask(reason, "PAYMENT_SOLD_OUT_AUTO_REFUND", gatewayPaymentId, expectedAmt));
      }

      jdbc.update(
          "UPDATE payments SET status = 'CAPTURED', gateway_payment_id = ?, raw_payload = ?, updated_at = ? WHERE id = ?",
          gatewayPaymentId, rawPayload, now, paymentId);

      int total = ((Number) row.get("total_paise")).intValue();
      boolean requiresCoupon = row.get("requires_coupon") == null || orderService.toBool(row.get("requires_coupon"));
      Integer tokenNo = finalizePaidOrderInTx(
          jdbc, tid, orderId,
          String.valueOf(row.get("student_name")),
          (String) row.get("pickup_slot_label"),
          row.get("subtotal_paise") != null ? ((Number) row.get("subtotal_paise")).intValue() : total,
          row.get("cgst_paise") != null ? ((Number) row.get("cgst_paise")).intValue() : 0,
          row.get("sgst_paise") != null ? ((Number) row.get("sgst_paise")).intValue() : 0,
          row.get("tax_paise") != null ? ((Number) row.get("tax_paise")).intValue() : 0,
          row.get("gst_rate_bps") != null ? ((Number) row.get("gst_rate_bps")).intValue() : 0,
          total,
          now,
          tokenDateOverride,
          requiresCoupon);

      return new ConfirmTxResult(tid, orderId, false, tokenNo, null);
    });

    if (txRes.autoRefund() != null) {
      AutoRefundTask task = txRes.autoRefund();
      String refundNow = Instant.now().toString();
      try {
        RefundResult refund = paymentAdapter.refundPayment(
            task.gatewayPaymentId(), task.amountPaise(), task.reason());
        db.withTenantTransaction(txRes.tenantId(), jdbc -> {
          jdbc.update(
              "UPDATE orders SET refund_status = 'REFUNDED', gateway_refund_id = ?, updated_at = ? "
                  + "WHERE id = ? AND tenant_id = ? AND refund_status != 'REFUNDED'",
              refund.refundId(), refundNow, txRes.orderId(), txRes.tenantId());
          jdbc.update(
              "UPDATE payments SET status = 'REFUNDED', updated_at = ? WHERE order_id = ? AND tenant_id = ?",
              refundNow, txRes.orderId(), txRes.tenantId());
          return null;
        });
        auditService.record(
            txRes.tenantId(), null, "system", "SYSTEM", task.auditAction(), "ORDER", txRes.orderId(),
            Map.of(
                "reason", task.reason(),
                "gatewayOrderId", gatewayOrderId,
                "gatewayPaymentId", gatewayPaymentId,
                "gatewayRefundId", refund.refundId(),
                "amountPaise", task.amountPaise()),
            null, null);
      } catch (Exception ex) {
        db.withTenantTransaction(txRes.tenantId(), jdbc -> {
          jdbc.update(
              "UPDATE orders SET refund_status = 'FAILED', updated_at = ? WHERE id = ? AND tenant_id = ?",
              refundNow, txRes.orderId(), txRes.tenantId());
          return null;
        });
        auditService.record(
            txRes.tenantId(), null, "system", "SYSTEM", task.auditAction() + "_FAILED", "ORDER",
            txRes.orderId(), Map.of("reason", task.reason(), "error", String.valueOf(ex.getMessage())),
            null, null);
        throw ex;
      }

      Map<String, Object> cancelled = orderService.getOrderById(txRes.orderId(), false, txRes.tenantId());
      realtimeBus.publish("order.updated", txRes.tenantId(), txRes.orderId(), "CANCELLED", null);
      realtimeBus.publishMenuUpdated(txRes.tenantId());
      return Map.of("order", cancelled, "alreadyConfirmed", false);
    }

    Map<String, Object> order = orderService.getOrderById(txRes.orderId(), false, txRes.tenantId());
    if (!txRes.alreadyConfirmed()) {
      realtimeBus.publish(
          "order.confirmed", txRes.tenantId(), txRes.orderId(), "PAID", txRes.tokenNo());
    }
    return Map.of("order", order, "alreadyConfirmed", txRes.alreadyConfirmed());
  }

  public void markPaymentFailed(String gatewayOrderId, String rawPayload) {
    String now = Instant.now().toString();
    db.withTransaction(jdbc -> {
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT order_id, tenant_id, status FROM payments WHERE gateway_order_id = ?",
          gatewayOrderId);
      if (rows.isEmpty() || !"CREATED".equals(rows.get(0).get("status"))) {
        return null;
      }
      String tid = (String) rows.get(0).get("tenant_id");
      String oid = (String) rows.get(0).get("order_id");
      jdbc.update(
          "UPDATE payments SET status = 'FAILED', raw_payload = ?, updated_at = ? "
              + "WHERE gateway_order_id = ? AND status = 'CREATED'",
          rawPayload, now, gatewayOrderId);
      orderService.releaseOrderInventoryInTx(jdbc, tid, oid, now);
      jdbc.update(
          "UPDATE orders SET status = 'CANCELLED', cancelled_at = ?, cancel_reason = 'Payment failed', updated_at = ? "
              + "WHERE id = ? AND status = 'PENDING_PAYMENT'",
          now, now, oid);
      return null;
    });
  }

  public Map<String, Object> cancelOrRefundOrder(
      String tenantIdIn,
      String orderId,
      String actorType,
      String reasonIn,
      String studentId,
      boolean hasOrderAccessToken) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    String reason = (reasonIn != null && !reasonIn.trim().isEmpty())
        ? reasonIn.trim()
        : ("STUDENT".equals(actorType) ? "Cancelled by student" : "Cancelled by staff");

    CancelTxResult txRes = db.withTenantTransaction(tid, jdbc -> {
      String lockSuffix = db.getDialect() == DbDialect.POSTGRES ? " FOR UPDATE" : "";
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT * FROM orders WHERE id = ? AND tenant_id = ?" + lockSuffix, orderId, tid);
      if (rows.isEmpty()) {
        throw new AppException(404, "ORDER_NOT_FOUND", "Order not found");
      }
      Map<String, Object> ord = rows.get(0);

      if ("STUDENT".equals(actorType)) {
        if ((studentId == null || studentId.isBlank()) && !hasOrderAccessToken) {
          throw new AppException(401, "UNAUTHORIZED", "Authentication or order access token required");
        }
        Object ownerId = ord.get("student_id");
        if (ownerId != null) {
          if (!ownerId.equals(studentId) && !hasOrderAccessToken) {
            throw new AppException(403, "FORBIDDEN", "You can only cancel your own orders");
          }
        } else if (!hasOrderAccessToken) {
          throw new AppException(403, "FORBIDDEN", "Order access token required to cancel guest orders");
        }
      }

      String status = String.valueOf(ord.get("status"));
      if ("CANCELLED".equals(status)) {
        return new CancelTxResult(true, false, "", 0);
      }
      if ("STUDENT".equals(actorType)) {
        if (!"PENDING_PAYMENT".equals(status) && !"PAID".equals(status)) {
          throw new AppException(
              409, "CANNOT_CANCEL_IN_PROGRESS",
              "Cannot cancel order once kitchen has started (" + status + "). Ask counter staff for help.");
        }
      } else if ("COLLECTED".equals(status)) {
        throw new AppException(409, "ALREADY_COLLECTED", "Cannot cancel or refund an already collected order");
      }

      String now = Instant.now().toString();
      List<Map<String, Object>> payRows = jdbc.queryForList(
          "SELECT * FROM payments WHERE order_id = ? AND tenant_id = ? LIMIT 1", orderId, tid);
      Map<String, Object> pay = payRows.isEmpty() ? null : payRows.get(0);
      boolean wasCaptured = pay != null && "CAPTURED".equals(pay.get("status"));
      boolean isCash = pay != null && "CASH".equals(pay.get("provider"));
      String refundStatus = !wasCaptured ? "NONE" : (isCash ? "REFUNDED" : "PENDING");
      int refundAmt = wasCaptured ? ((Number) pay.get("amount_paise")).intValue() : 0;
      String cashRefundId = (wasCaptured && isCash)
          ? "cash_rfnd_" + orderId.substring(0, Math.min(12, orderId.length())) : null;

      int cancelled = jdbc.update(
          "UPDATE orders SET status = 'CANCELLED', cancelled_at = ?, cancel_reason = ?, "
              + "refund_status = ?, refund_amount_paise = ?, gateway_refund_id = ?, updated_at = ? "
              + "WHERE id = ? AND tenant_id = ? AND status <> 'CANCELLED'",
          now, reason, refundStatus, refundAmt, cashRefundId, now, orderId, tid);
      if (cancelled == 0) {
        return new CancelTxResult(true, false, "", 0);
      }

      if (wasCaptured && isCash) {
        jdbc.update("UPDATE payments SET status = 'REFUNDED', updated_at = ? WHERE id = ? AND tenant_id = ?",
            now, pay.get("id"), tid);
      }
      jdbc.update(
          "UPDATE coupons SET invalidated_at = COALESCE(invalidated_at, ?) WHERE order_id = ? AND tenant_id = ?",
          now, orderId, tid);
      jdbc.update(
          "UPDATE print_jobs SET status = 'FAILED', last_error = ?, updated_at = ? "
              + "WHERE order_id = ? AND tenant_id = ? AND status = 'PENDING'",
          "Order cancelled: " + reason, now, orderId, tid);
      orderService.releaseOrderInventoryInTx(jdbc, tid, orderId, now);

      String gwPayId = pay != null && pay.get("gateway_payment_id") != null
          ? String.valueOf(pay.get("gateway_payment_id")) : "";
      return new CancelTxResult(false, wasCaptured && !isCash && !gwPayId.isBlank(), gwPayId, refundAmt);
    });

    if (txRes.needsGatewayRefund()) {
      String now = Instant.now().toString();
      try {
        RefundResult rfnd = paymentAdapter.refundPayment(
            txRes.gatewayPaymentId(), txRes.amountPaise(), reason);
        db.withTenantTransaction(tid, jdbc -> {
          jdbc.update(
              "UPDATE orders SET refund_status = 'REFUNDED', gateway_refund_id = ?, updated_at = ? "
                  + "WHERE id = ? AND tenant_id = ?",
              rfnd.refundId(), now, orderId, tid);
          jdbc.update(
              "UPDATE payments SET status = 'REFUNDED', updated_at = ? WHERE order_id = ? AND tenant_id = ?",
              now, orderId, tid);
          return null;
        });
      } catch (Exception ex) {
        db.withTenantTransaction(tid, jdbc -> {
          jdbc.update(
              "UPDATE orders SET refund_status = 'FAILED', updated_at = ? WHERE id = ? AND tenant_id = ?",
              now, orderId, tid);
          return null;
        });
        throw ex;
      }
    }

    Map<String, Object> updated = orderService.getOrderById(orderId, true, tid);
    if (!txRes.alreadyCancelled()) {
      Integer tokenNo = updated.get("tokenNo") instanceof Number n ? n.intValue() : null;
      realtimeBus.publish("order.updated", tid, orderId, "CANCELLED", tokenNo);
      realtimeBus.publishMenuUpdated(tid);
    }
    return Map.of("order", updated, "alreadyCancelled", txRes.alreadyCancelled());
  }

  public Map<String, Object> handoverInstantOrder(
      String tenantIdIn,
      String orderId,
      String studentId,
      boolean hasOrderAccessToken) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    String now = Instant.now().toString();

    db.withTenantTransaction(tid, jdbc -> {
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT id, student_id, status, requires_coupon, instant_status FROM orders WHERE id = ? AND tenant_id = ?",
          orderId, tid);
      if (rows.isEmpty()) {
        throw new AppException(404, "ORDER_NOT_FOUND", "Order not found");
      }
      Map<String, Object> ord = rows.get(0);

      if ((studentId == null || studentId.isBlank()) && !hasOrderAccessToken) {
        throw new AppException(401, "UNAUTHORIZED", "Authentication or order access token required");
      }
      Object ownerId = ord.get("student_id");
      if (ownerId != null) {
        if (!ownerId.equals(studentId) && !hasOrderAccessToken) {
          throw new AppException(403, "FORBIDDEN", "You can only confirm your own order");
        }
      } else if (!hasOrderAccessToken) {
        throw new AppException(403, "FORBIDDEN", "Order access token required to confirm guest order");
      }

      boolean requiresCoupon = ord.get("requires_coupon") == null || orderService.toBool(ord.get("requires_coupon"));
      String instantStatus = ord.get("instant_status") != null ? String.valueOf(ord.get("instant_status")) : (requiresCoupon ? "NONE" : "PENDING");
      if ("NONE".equals(instantStatus)) {
        throw new AppException(
            400, "COUPON_REQUIRED", "This order has no instant items and requires a coupon QR scan");
      }

      int updated;
      if (!requiresCoupon) {
        updated = jdbc.update(
            "UPDATE orders SET instant_status = 'DONE', instant_collected_at = ?, "
                + "status = 'COLLECTED', collected_at = ?, updated_at = ? "
                + "WHERE id = ? AND tenant_id = ? AND requires_coupon = ? AND instant_status = 'PENDING' AND status = 'PAID'",
            now, now, now, orderId, tid, orderService.dbBool(false));
      } else {
        // Mixed order: mark ONLY the instant portion DONE; kitchen portion continues independently.
        updated = jdbc.update(
            "UPDATE orders SET instant_status = 'DONE', instant_collected_at = ?, updated_at = ? "
                + "WHERE id = ? AND tenant_id = ? AND instant_status = 'PENDING' "
                + "AND status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED')",
            now, now, orderId, tid);
      }

      if (updated == 0) {
        String status = String.valueOf(ord.get("status"));
        if ("DONE".equals(instantStatus) || (!requiresCoupon && "COLLECTED".equals(status))) {
          throw new AppException(409, "ALREADY_HANDED_OVER", "DONE has already been tapped for these instant items");
        }
        if ("CANCELLED".equals(status)) {
          throw new AppException(409, "ORDER_CANCELLED", "This order was cancelled");
        }
        throw new AppException(
            409, "ORDER_NOT_PAID", "Order must be PAID before marking DONE (current status: " + status + ")");
      }
      return null;
    });

    Map<String, Object> updated = orderService.getOrderById(orderId, false, tid);
    Integer tokenNo = updated.get("tokenNo") instanceof Number n ? n.intValue() : null;
    realtimeBus.publish("order.updated", tid, orderId, String.valueOf(updated.get("status")), tokenNo);
    return updated;
  }
}
