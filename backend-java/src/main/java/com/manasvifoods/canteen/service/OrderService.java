package com.manasvifoods.canteen.service;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.db.DbDialect;
import com.manasvifoods.canteen.service.PaymentAdapter.GatewayOrder;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

@Service
public class OrderService {

  public record OrderItemInput(String menuItemId, int quantity) {}

  protected record TenantOrderConfig(
      String name, String timezone, String gstNumber, int gstRateBps, int avgPrepMinutes) {}

  protected record ValidatedLineItem(
      String id, String menuItemId, String itemName, int unitPricePaise, int quantity, int lineTotalPaise, boolean isInstant) {}

  protected record OrderTotals(
      int subtotalPaise,
      int taxPaise,
      int cgstPaise,
      int sgstPaise,
      int gstRateBps,
      int totalPaise,
      String pickupSlotLabel,
      boolean requiresCoupon) {}

  private final DbClient db;
  private final AppProperties props;
  private final PaymentAdapter paymentAdapter;
  private final RealtimeBus realtimeBus;
  private final DatabaseSeeder seeder;

  public OrderService(
      DbClient db,
      AppProperties props,
      PaymentAdapter paymentAdapter,
      RealtimeBus realtimeBus,
      DatabaseSeeder seeder) {
    this.db = db;
    this.props = props;
    this.paymentAdapter = paymentAdapter;
    this.realtimeBus = realtimeBus;
    this.seeder = seeder;
  }

  protected int calculateWaitMinutes(int activeOrders, int avgPrepMinutes) {
    return Math.min(60, Math.max(avgPrepMinutes, (int) Math.ceil((activeOrders + 1) * (avgPrepMinutes * 0.65))));
  }

  protected TenantOrderConfig fetchTenantOrderConfig(JdbcTemplate jdbc, String tenantId) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT name, timezone, gst_number, gst_rate_bps, avg_prep_minutes FROM tenants WHERE id = ?",
        tenantId);
    if (rows.isEmpty()) {
      return new TenantOrderConfig(
          props.getCanteenName(), props.getCanteenTimezone(), "", 0, 4);
    }
    Map<String, Object> r = rows.get(0);
    String tz = r.get("timezone") != null && !String.valueOf(r.get("timezone")).isBlank()
        ? String.valueOf(r.get("timezone")) : props.getCanteenTimezone();
    return new TenantOrderConfig(
        String.valueOf(r.get("name")),
        tz,
        r.get("gst_number") != null ? String.valueOf(r.get("gst_number")) : "",
        ((Number) r.get("gst_rate_bps")).intValue(),
        ((Number) r.get("avg_prep_minutes")).intValue());
  }

  public Map<String, Object> getQueueEstimate(String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    return db.withTenantTransaction(tid, jdbc -> {
      TenantOrderConfig cfg = fetchTenantOrderConfig(jdbc, tid);
      String today = LocalDate.now(ZoneId.of(cfg.timezone())).toString();
      Integer active = jdbc.queryForObject(
          "SELECT COUNT(*) FROM orders WHERE tenant_id = ? AND token_date = ? AND status IN ('PAID', 'PREPARING')",
          Integer.class, tid, today);
      int activeCount = active != null ? active : 0;
      return Map.of(
          "activeOrders", activeCount,
          "avgPrepMinutes", cfg.avgPrepMinutes(),
          "estimatedWaitMinutes", calculateWaitMinutes(activeCount, cfg.avgPrepMinutes()));
    });
  }

  public List<Map<String, Object>> listPickupSlots(String date, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    String targetDate = date;
    if (targetDate == null || targetDate.isBlank()) {
      TenantOrderConfig cfg = db.withTenantTransaction(tid, j -> fetchTenantOrderConfig(j, tid));
      targetDate = LocalDate.now(ZoneId.of(cfg.timezone())).toString();
    }
    seeder.ensureTodayPickupSlots(tid, targetDate);
    String finalDate = targetDate;
    return db.withTenantTransaction(tid, jdbc -> jdbc.queryForList(
        "SELECT * FROM pickup_slots WHERE tenant_id = ? AND slot_date = ? AND is_active = ? ORDER BY start_time ASC",
        tid, finalDate, dbBool(true)).stream().map(this::mapSlotRow).toList());
  }

  public Map<String, Object> createPickupSlot(
      String slotDateIn, String label, String startTime, String endTime, int maxOrders, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    String id = UUID.randomUUID().toString();
    String now = Instant.now().toString();
    return db.withTenantTransaction(tid, jdbc -> {
      String slotDate = slotDateIn;
      if (slotDate == null || slotDate.isBlank()) {
        slotDate = LocalDate.now(ZoneId.of(fetchTenantOrderConfig(jdbc, tid).timezone())).toString();
      }
      jdbc.update(
          "INSERT INTO pickup_slots (id, tenant_id, slot_date, label, start_time, end_time, max_orders, booked_count, is_active, created_at) "
              + "VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
          id, tid, slotDate, label.trim(), startTime, endTime, maxOrders, dbBool(true), now);
      return mapSlotRow(jdbc.queryForMap(
          "SELECT * FROM pickup_slots WHERE id = ? AND tenant_id = ?", id, tid));
    });
  }

  public Map<String, Object> createOrder(
      String tenantIdIn,
      String studentId,
      String studentName,
      String studentPhone,
      String pickupSlotId,
      List<OrderItemInput> items) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    String orderId = UUID.randomUUID().toString();
    String now = Instant.now().toString();

    OrderTotals totals = db.withTenantTransaction(tid, jdbc ->
        insertValidatedOrderInTx(jdbc, tid, orderId, studentId, studentName, studentPhone, pickupSlotId, items, now));

    GatewayOrder gwOrder;
    try {
      gwOrder = paymentAdapter.createOrder(orderId, totals.totalPaise(), "INR", "ord_" + orderId);
    } catch (Exception ex) {
      db.withTenantTransaction(tid, jdbc -> {
        String failNow = Instant.now().toString();
        releaseOrderInventoryInTx(jdbc, tid, orderId, failNow);
        jdbc.update(
            "UPDATE orders SET status = 'CANCELLED', cancelled_at = ?, cancel_reason = 'Gateway init failed', updated_at = ? "
                + "WHERE id = ? AND tenant_id = ?",
            failNow, failNow, orderId, tid);
        return null;
      });
      throw ex;
    }

    db.withTenantTransaction(tid, jdbc -> {
      jdbc.update(
          "INSERT INTO payments (id, tenant_id, order_id, provider, gateway_order_id, amount_paise, currency, status, created_at, updated_at) "
              + "VALUES (?, ?, ?, ?, ?, ?, ?, 'CREATED', ?, ?)",
          UUID.randomUUID().toString(),
          tid,
          orderId,
          gwOrder.provider(),
          gwOrder.gatewayOrderId(),
          gwOrder.amountPaise(),
          gwOrder.currency(),
          now,
          now);
      return null;
    });

    realtimeBus.publishMenuUpdated(tid);
    Map<String, Object> order = getOrderById(orderId, false, tid);
    if (gwOrder.keyId() != null && order.get("payment") instanceof Map<?, ?> payMap) {
      @SuppressWarnings("unchecked")
      Map<String, Object> mutablePay = (Map<String, Object>) payMap;
      mutablePay.put("keyId", gwOrder.keyId());
    }
    return order;
  }

  protected OrderTotals insertValidatedOrderInTx(
      JdbcTemplate jdbc,
      String tenantId,
      String orderId,
      String studentId,
      String studentName,
      String studentPhone,
      String pickupSlotId,
      List<OrderItemInput> items,
      String now) {
    String pickupSlotLabel = null;
    if (pickupSlotId != null && !pickupSlotId.isBlank()) {
      int booked = jdbc.update(
          "UPDATE pickup_slots SET booked_count = booked_count + 1 "
              + "WHERE id = ? AND tenant_id = ? AND is_active = ? AND booked_count < max_orders",
          pickupSlotId, tenantId, dbBool(true));
      if (booked == 0) {
        List<Map<String, Object>> exists = jdbc.queryForList(
            "SELECT id, is_active FROM pickup_slots WHERE id = ? AND tenant_id = ?",
            pickupSlotId, tenantId);
        if (exists.isEmpty()) {
          throw new AppException(404, "SLOT_NOT_FOUND", "Pickup slot not found");
        }
        if (!toBool(exists.get(0).get("is_active"))) {
          throw new AppException(409, "SLOT_INACTIVE", "Pickup slot is no longer active");
        }
        throw new AppException(
            409, "SLOT_FULL", "This pickup time slot is full. Please choose another slot.");
      }
      pickupSlotLabel = jdbc.queryForObject(
          "SELECT label FROM pickup_slots WHERE id = ? AND tenant_id = ?",
          String.class, pickupSlotId, tenantId);
    }

    Map<String, Integer> merged = new TreeMap<>();
    for (OrderItemInput item : items) {
      merged.merge(item.menuItemId(), item.quantity(), Integer::sum);
    }

    int subtotalPaise = 0;
    List<ValidatedLineItem> lineItems = new ArrayList<>();
    for (Map.Entry<String, Integer> entry : merged.entrySet()) {
      String menuItemId = entry.getKey();
      int qty = entry.getValue();

      int updated = jdbc.update(
          "UPDATE menu_items SET "
              + "remaining_stock = CASE WHEN remaining_stock IS NOT NULL THEN remaining_stock - ? ELSE NULL END, "
              + "is_available = CASE WHEN remaining_stock IS NOT NULL AND remaining_stock - ? <= 0 THEN ? ELSE is_available END, "
              + "updated_at = ? "
              + "WHERE id = ? AND tenant_id = ? AND is_available = ? AND (remaining_stock IS NULL OR remaining_stock >= ?)",
          qty, qty, dbBool(false), now, menuItemId, tenantId, dbBool(true), qty);

      if (updated == 0) {
        List<Map<String, Object>> check = jdbc.queryForList(
            "SELECT id, name, is_available, remaining_stock FROM menu_items WHERE id = ? AND tenant_id = ?",
            menuItemId, tenantId);
        if (check.isEmpty()) {
          throw new AppException(404, "MENU_ITEM_NOT_FOUND", "Menu item " + menuItemId + " not found");
        }
        Map<String, Object> r = check.get(0);
        Number rem = (Number) r.get("remaining_stock");
        if (!toBool(r.get("is_available")) || (rem != null && rem.intValue() == 0)) {
          throw new AppException(409, "ITEM_SOLD_OUT", r.get("name") + " is currently sold out");
        }
        throw new AppException(
            409, "INSUFFICIENT_STOCK", "Only " + rem + " left for " + r.get("name"));
      }

      Map<String, Object> mRow = jdbc.queryForMap(
          "SELECT id, name, price_paise, is_instant FROM menu_items WHERE id = ? AND tenant_id = ?",
          menuItemId, tenantId);
      int unitPrice = ((Number) mRow.get("price_paise")).intValue();
      int lineTotal = unitPrice * qty;
      boolean isInstant = mRow.get("is_instant") != null && toBool(mRow.get("is_instant"));
      subtotalPaise += lineTotal;

      lineItems.add(new ValidatedLineItem(
          UUID.randomUUID().toString(),
          menuItemId,
          String.valueOf(mRow.get("name")),
          unitPrice,
          qty,
          lineTotal,
          isInstant));
    }

    // Mixed orders split into two independent copies on one payment:
    // instant items -> counter-grab DONE button on student phone;
    // kitchen items -> token + coupons + immediate kitchen PREPARING queue.
    boolean hasInstant = lineItems.stream().anyMatch(ValidatedLineItem::isInstant);
    boolean hasKitchen = lineItems.stream().anyMatch(li -> !li.isInstant());
    boolean requiresCoupon = hasKitchen;
    String instantStatus = hasInstant ? "PENDING" : "NONE";

    TenantOrderConfig cfg = fetchTenantOrderConfig(jdbc, tenantId);
    int gstRateBps = cfg.gstRateBps();
    int taxPaise = gstRateBps > 0 ? Math.round((subtotalPaise * gstRateBps) / 10000.0f) : 0;
    int cgstPaise = taxPaise / 2;
    int sgstPaise = taxPaise - cgstPaise;
    int totalPaise = subtotalPaise + taxPaise;

    String cleanPhone = (studentPhone != null && !studentPhone.isBlank()) ? studentPhone.trim() : null;
    jdbc.update(
        "INSERT INTO orders (id, tenant_id, student_id, student_name, student_phone, status, requires_coupon, instant_status, "
            + "subtotal_paise, tax_paise, cgst_paise, sgst_paise, gst_rate_bps, total_paise, "
            + "pickup_slot_id, pickup_slot_label, created_at, updated_at) "
            + "VALUES (?, ?, ?, ?, ?, 'PENDING_PAYMENT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        orderId, tenantId, studentId, studentName.trim(), cleanPhone, dbBool(requiresCoupon), instantStatus,
        subtotalPaise, taxPaise, cgstPaise, sgstPaise, gstRateBps, totalPaise,
        pickupSlotId, pickupSlotLabel, now, now);

    for (ValidatedLineItem li : lineItems) {
      jdbc.update(
          "INSERT INTO order_items (id, tenant_id, order_id, menu_item_id, item_name, unit_price_paise, quantity, line_total_paise, is_instant) "
              + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          li.id(), tenantId, orderId, li.menuItemId(), li.itemName(), li.unitPricePaise(), li.quantity(), li.lineTotalPaise(), dbBool(li.isInstant()));
    }

    return new OrderTotals(subtotalPaise, taxPaise, cgstPaise, sgstPaise, gstRateBps, totalPaise, pickupSlotLabel, requiresCoupon);
  }

  protected void releaseOrderInventoryInTx(JdbcTemplate jdbc, String tenantId, String orderId, String now) {
    List<Map<String, Object>> ordRows = jdbc.queryForList(
        "SELECT pickup_slot_id, stock_reserved FROM orders WHERE id = ? AND tenant_id = ?",
        orderId, tenantId);
    if (ordRows.isEmpty() || !toBool(ordRows.get(0).get("stock_reserved"))) {
      return;
    }

    List<Map<String, Object>> items = jdbc.queryForList(
        "SELECT menu_item_id, quantity FROM order_items WHERE order_id = ? AND tenant_id = ?",
        orderId, tenantId);
    for (Map<String, Object> item : items) {
      int qty = ((Number) item.get("quantity")).intValue();
      jdbc.update(
          "UPDATE menu_items SET "
              + "remaining_stock = CASE WHEN remaining_stock IS NOT NULL THEN remaining_stock + ? ELSE NULL END, "
              + "is_available = CASE WHEN manually_unavailable = ? THEN is_available "
              + "WHEN remaining_stock IS NOT NULL AND remaining_stock + ? > 0 THEN ? ELSE is_available END, "
              + "updated_at = ? "
              + "WHERE id = ? AND tenant_id = ?",
          qty, dbBool(true), qty, dbBool(true), now, item.get("menu_item_id"), tenantId);
    }

    Object slotId = ordRows.get(0).get("pickup_slot_id");
    if (slotId instanceof String s && !s.isBlank()) {
      String clamp = db.getDialect() == DbDialect.POSTGRES
          ? "GREATEST(0, booked_count - 1)" : "MAX(0, booked_count - 1)";
      jdbc.update(
          "UPDATE pickup_slots SET booked_count = " + clamp + " WHERE id = ? AND tenant_id = ?",
          s, tenantId);
    }

    jdbc.update("UPDATE orders SET stock_reserved = ? WHERE id = ? AND tenant_id = ?",
        dbBool(false), orderId, tenantId);
  }

  public Map<String, Object> getOrderById(String orderId, boolean includePrintJobs, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    return db.withTenantTransaction(tid, jdbc -> {
      List<Map<String, Object>> orders = jdbc.queryForList(
          "SELECT * FROM orders WHERE id = ? AND tenant_id = ?", orderId, tid);
      if (orders.isEmpty()) {
        throw new AppException(404, "ORDER_NOT_FOUND", "Order not found");
      }
      List<Map<String, Object>> items = jdbc.queryForList(
          "SELECT * FROM order_items WHERE order_id = ? AND tenant_id = ? ORDER BY id ASC",
          orderId, tid).stream().map(this::mapOrderItemRow).toList();
      List<Map<String, Object>> coupons = jdbc.queryForList(
          "SELECT * FROM coupons WHERE order_id = ? AND tenant_id = ? ORDER BY type ASC",
          orderId, tid).stream().map(this::mapCouponRow).toList();
      List<Map<String, Object>> payments = jdbc.queryForList(
          "SELECT * FROM payments WHERE order_id = ? AND tenant_id = ? LIMIT 1",
          orderId, tid);
      List<Map<String, Object>> printJobs = includePrintJobs
          ? jdbc.queryForList(
              "SELECT * FROM print_jobs WHERE order_id = ? AND tenant_id = ? ORDER BY created_at ASC",
              orderId, tid).stream().map(this::mapPrintJobRow).toList()
          : null;

      return mapOrderRow(
          orders.get(0),
          items,
          coupons,
          printJobs,
          payments.isEmpty() ? null : payments.get(0));
    });
  }

  public List<Map<String, Object>> listStudentOrders(String studentId, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    return db.withTenantTransaction(tid, jdbc -> {
      List<Map<String, Object>> orders = jdbc.queryForList(
          "SELECT * FROM orders WHERE tenant_id = ? AND student_id = ? AND status != 'PENDING_PAYMENT' "
              + "ORDER BY created_at DESC LIMIT 30",
          tid, studentId);
      if (orders.isEmpty()) {
        return List.of();
      }
      List<String> orderIds = orders.stream().map(o -> (String) o.get("id")).toList();
      String placeholders = String.join(", ", orderIds.stream().map(x -> "?").toList());
      List<Object> params = new ArrayList<>();
      params.add(tid);
      params.addAll(orderIds);

      Map<String, List<Map<String, Object>>> itemsByOrder = new HashMap<>();
      for (Map<String, Object> r : jdbc.queryForList(
          "SELECT * FROM order_items WHERE tenant_id = ? AND order_id IN (" + placeholders + ")",
          params.toArray())) {
        itemsByOrder.computeIfAbsent((String) r.get("order_id"), k -> new ArrayList<>())
            .add(mapOrderItemRow(r));
      }

      Map<String, List<Map<String, Object>>> couponsByOrder = new HashMap<>();
      for (Map<String, Object> r : jdbc.queryForList(
          "SELECT * FROM coupons WHERE tenant_id = ? AND order_id IN (" + placeholders + ")",
          params.toArray())) {
        couponsByOrder.computeIfAbsent((String) r.get("order_id"), k -> new ArrayList<>())
            .add(mapCouponRow(r));
      }

      return orders.stream().map(o -> mapOrderRow(
          o,
          itemsByOrder.getOrDefault((String) o.get("id"), List.of()),
          couponsByOrder.getOrDefault((String) o.get("id"), List.of()),
          null,
          null)).toList();
    });
  }

  public Map<String, Object> getPublicDisplayBoard(String date, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    return db.withTenantTransaction(tid, jdbc -> {
      TenantOrderConfig cfg = fetchTenantOrderConfig(jdbc, tid);
      String tokenDate = (date != null && !date.isBlank())
          ? date : LocalDate.now(ZoneId.of(cfg.timezone())).toString();
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT token_no, student_name, status, pickup_slot_label FROM orders "
              + "WHERE tenant_id = ? AND token_date = ? AND status IN ('PAID', 'PREPARING', 'READY') ORDER BY token_no ASC",
          tid, tokenDate);
      Integer active = jdbc.queryForObject(
          "SELECT COUNT(*) FROM orders WHERE tenant_id = ? AND token_date = ? AND status IN ('PAID', 'PREPARING')",
          Integer.class, tid, tokenDate);
      int est = calculateWaitMinutes(active != null ? active : 0, cfg.avgPrepMinutes());

      List<Map<String, Object>> nowPreparing = new ArrayList<>();
      List<Map<String, Object>> ready = new ArrayList<>();
      for (Map<String, Object> r : rows) {
        if (r.get("token_no") == null) continue;
        String first = String.valueOf(r.get("student_name")).trim().split("\\s+")[0];
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("tokenNo", ((Number) r.get("token_no")).intValue());
        entry.put("studentName", first.isEmpty() ? "Guest" : first);
        entry.put("pickupSlotLabel", r.get("pickup_slot_label"));
        if ("READY".equals(r.get("status"))) {
          ready.add(entry);
        } else {
          nowPreparing.add(entry);
        }
      }

      Map<String, Object> board = new LinkedHashMap<>();
      board.put("canteenName", cfg.name());
      board.put("tokenDate", tokenDate);
      board.put("nowPreparing", nowPreparing);
      board.put("readyForCollection", ready);
      board.put("estimatedWaitMinutes", est);
      board.put("updatedAt", Instant.now().toString());
      return board;
    });
  }

  protected Map<String, Object> mapOrderRow(
      Map<String, Object> o,
      List<Map<String, Object>> items,
      List<Map<String, Object>> coupons,
      List<Map<String, Object>> printJobs,
      Map<String, Object> payment) {
    int total = ((Number) o.get("total_paise")).intValue();
    Map<String, Object> dto = new LinkedHashMap<>();
    dto.put("id", o.get("id"));
    dto.put("tenantId", o.get("tenant_id"));
    dto.put("studentId", o.get("student_id"));
    dto.put("studentName", o.get("student_name"));
    dto.put("studentPhone", o.get("student_phone"));
    dto.put("status", o.get("status"));
    dto.put("subtotalPaise", o.get("subtotal_paise") != null ? ((Number) o.get("subtotal_paise")).intValue() : total);
    dto.put("taxPaise", o.get("tax_paise") != null ? ((Number) o.get("tax_paise")).intValue() : 0);
    dto.put("cgstPaise", o.get("cgst_paise") != null ? ((Number) o.get("cgst_paise")).intValue() : 0);
    dto.put("sgstPaise", o.get("sgst_paise") != null ? ((Number) o.get("sgst_paise")).intValue() : 0);
    dto.put("gstRateBps", o.get("gst_rate_bps") != null ? ((Number) o.get("gst_rate_bps")).intValue() : 0);
    dto.put("totalPaise", total);
    dto.put("tokenDate", o.get("token_date"));
    dto.put("tokenNo", o.get("token_no") != null ? ((Number) o.get("token_no")).intValue() : null);
    dto.put("requiresCoupon", o.get("requires_coupon") == null || toBool(o.get("requires_coupon")));
    dto.put("instantStatus", o.get("instant_status") != null ? String.valueOf(o.get("instant_status")) : "NONE");
    dto.put("instantCollectedAt", strOrNull(o.get("instant_collected_at")));
    dto.put("pickupSlotId", o.get("pickup_slot_id"));
    dto.put("pickupSlotLabel", o.get("pickup_slot_label"));
    dto.put("estimatedReadyAt", strOrNull(o.get("estimated_ready_at")));
    dto.put("readyAt", strOrNull(o.get("ready_at")));
    dto.put("cancelledAt", strOrNull(o.get("cancelled_at")));
    dto.put("cancelReason", o.get("cancel_reason"));
    dto.put("refundStatus", o.get("refund_status") != null ? o.get("refund_status") : "NONE");
    dto.put("refundAmountPaise", o.get("refund_amount_paise") != null ? ((Number) o.get("refund_amount_paise")).intValue() : 0);
    dto.put("gatewayRefundId", o.get("gateway_refund_id"));
    dto.put("createdAt", String.valueOf(o.get("created_at")));
    dto.put("updatedAt", String.valueOf(o.get("updated_at")));
    dto.put("paidAt", strOrNull(o.get("paid_at")));
    dto.put("collectedAt", strOrNull(o.get("collected_at")));
    dto.put("items", items);
    dto.put("coupons", coupons);
    if (printJobs != null) {
      dto.put("printJobs", printJobs);
    }
    if (payment != null) {
      Map<String, Object> pay = new LinkedHashMap<>();
      pay.put("provider", payment.get("provider"));
      pay.put("gatewayOrderId", payment.get("gateway_order_id"));
      pay.put("gatewayPaymentId", payment.get("gateway_payment_id"));
      pay.put("status", payment.get("status"));
      dto.put("payment", pay);
    }
    return dto;
  }

  protected Map<String, Object> mapOrderItemRow(Map<String, Object> r) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", r.get("id"));
    m.put("menuItemId", r.get("menu_item_id"));
    m.put("itemName", r.get("item_name"));
    m.put("unitPricePaise", ((Number) r.get("unit_price_paise")).intValue());
    m.put("quantity", ((Number) r.get("quantity")).intValue());
    m.put("lineTotalPaise", ((Number) r.get("line_total_paise")).intValue());
    m.put("isInstant", r.get("is_instant") != null && toBool(r.get("is_instant")));
    return m;
  }

  protected Map<String, Object> mapCouponRow(Map<String, Object> r) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", r.get("id"));
    m.put("orderId", r.get("order_id"));
    m.put("type", r.get("type"));
    m.put("tokenDate", r.get("token_date"));
    m.put("tokenNo", ((Number) r.get("token_no")).intValue());
    m.put("qrCode", r.get("qr_code"));
    m.put("printedAt", strOrNull(r.get("printed_at")));
    m.put("invalidatedAt", strOrNull(r.get("invalidated_at")));
    m.put("createdAt", String.valueOf(r.get("created_at")));
    return m;
  }

  protected Map<String, Object> mapPrintJobRow(Map<String, Object> r) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", r.get("id"));
    m.put("tenantId", r.get("tenant_id"));
    m.put("orderId", r.get("order_id"));
    m.put("couponId", r.get("coupon_id"));
    m.put("couponType", r.get("coupon_type"));
    m.put("status", r.get("status"));
    m.put("attempts", ((Number) r.get("attempts")).intValue());
    m.put("maxAttempts", ((Number) r.get("max_attempts")).intValue());
    m.put("nextRetryAt", String.valueOf(r.get("next_retry_at")));
    m.put("lastError", r.get("last_error"));
    m.put("printedAt", strOrNull(r.get("printed_at")));
    m.put("createdAt", String.valueOf(r.get("created_at")));
    m.put("updatedAt", String.valueOf(r.get("updated_at")));
    return m;
  }

  protected Map<String, Object> mapSlotRow(Map<String, Object> r) {
    int max = ((Number) r.get("max_orders")).intValue();
    int booked = ((Number) r.get("booked_count")).intValue();
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", r.get("id"));
    m.put("slotDate", r.get("slot_date"));
    m.put("label", r.get("label"));
    m.put("startTime", r.get("start_time"));
    m.put("endTime", r.get("end_time"));
    m.put("maxOrders", max);
    m.put("bookedCount", booked);
    m.put("remainingCapacity", Math.max(0, max - booked));
    m.put("isActive", toBool(r.get("is_active")));
    return m;
  }

  protected Object dbBool(boolean v) {
    return db.getDialect() == DbDialect.POSTGRES ? v : (v ? 1 : 0);
  }

  protected boolean toBool(Object v) {
    if (v instanceof Boolean b) return b;
    if (v instanceof Number n) return n.intValue() != 0;
    return false;
  }

  protected String strOrNull(Object v) {
    return v != null ? String.valueOf(v) : null;
  }
}
