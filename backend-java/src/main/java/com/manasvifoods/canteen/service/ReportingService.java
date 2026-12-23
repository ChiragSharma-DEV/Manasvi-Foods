package com.manasvifoods.canteen.service;

import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.service.OrderService.TenantOrderConfig;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.springframework.stereotype.Service;

@Service
public class ReportingService {

  private final DbClient db;
  private final OrderService orderService;

  public ReportingService(DbClient db, OrderService orderService) {
    this.db = db;
    this.orderService = orderService;
  }

  public Map<String, Object> getDailySummary(String dateIn, String tenantIdIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    return db.withTenantTransaction(tid, jdbc -> {
      TenantOrderConfig cfg = orderService.fetchTenantOrderConfig(jdbc, tid);
      String targetDate = (dateIn != null && !dateIn.isBlank())
          ? dateIn : LocalDate.now(ZoneId.of(cfg.timezone())).toString();

      List<Map<String, Object>> orders = jdbc.queryForList(
          "SELECT status, total_paise, tax_paise, refund_amount_paise FROM orders "
              + "WHERE tenant_id = ? AND token_date = ? "
              + "AND status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED')",
          tid, targetDate);

      Map<String, Integer> counts = new LinkedHashMap<>();
      counts.put("PAID", 0);
      counts.put("PREPARING", 0);
      counts.put("READY", 0);
      counts.put("COLLECTED", 0);
      counts.put("CANCELLED", 0);
      int totalOrders = 0;
      int totalRevenue = 0;
      int taxCollected = 0;
      int cancelledOrders = 0;
      int refunded = 0;

      for (Map<String, Object> r : orders) {
        String st = String.valueOf(r.get("status"));
        counts.merge(st, 1, Integer::sum);
        if ("CANCELLED".equals(st)) {
          cancelledOrders++;
          refunded += num(r.get("refund_amount_paise"));
        } else {
          totalOrders++;
          totalRevenue += num(r.get("total_paise"));
          taxCollected += num(r.get("tax_paise"));
        }
      }

      List<Map<String, Object>> topItems = jdbc.queryForList(
          "SELECT oi.item_name, SUM(oi.quantity) AS qty, SUM(oi.line_total_paise) AS rev "
              + "FROM order_items oi JOIN orders o ON o.id = oi.order_id "
              + "WHERE o.tenant_id = ? AND o.token_date = ? "
              + "AND o.status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED') "
              + "GROUP BY oi.item_name ORDER BY qty DESC LIMIT 10",
          tid, targetDate).stream().map(r -> Map.<String, Object>of(
              "itemName", r.get("item_name"),
              "quantity", num(r.get("qty")),
              "revenuePaise", num(r.get("rev")))).toList();

      Map<String, Integer> printStats = new LinkedHashMap<>();
      printStats.put("PENDING", 0);
      printStats.put("PRINTING", 0);
      printStats.put("DONE", 0);
      printStats.put("FAILED", 0);
      for (Map<String, Object> r : jdbc.queryForList(
          "SELECT pj.status, COUNT(*) AS cnt FROM print_jobs pj JOIN orders o ON o.id = pj.order_id "
              + "WHERE o.tenant_id = ? AND o.token_date = ? GROUP BY pj.status",
          tid, targetDate)) {
        printStats.put(String.valueOf(r.get("status")), num(r.get("cnt")));
      }

      Map<String, Object> summary = new LinkedHashMap<>();
      summary.put("date", targetDate);
      summary.put("totalOrders", totalOrders);
      summary.put("totalRevenuePaise", totalRevenue);
      summary.put("taxCollectedPaise", taxCollected);
      summary.put("cancelledOrders", cancelledOrders);
      summary.put("refundedPaise", refunded);
      summary.put("countsByStatus", counts);
      summary.put("topItems", topItems);
      summary.put("printStats", printStats);
      return summary;
    });
  }

  public Map<String, Object> getSalesReport(String tenantIdIn, String rangeIn, String anchorDateIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    String range = ("weekly".equals(rangeIn) || "monthly".equals(rangeIn)) ? rangeIn : "daily";
    int daysBack = "monthly".equals(range) ? 29 : ("weekly".equals(range) ? 6 : 0);

    return db.withTenantTransaction(tid, jdbc -> {
      TenantOrderConfig cfg = orderService.fetchTenantOrderConfig(jdbc, tid);
      ZoneId zone = ZoneId.of(cfg.timezone());
      String toDate = (anchorDateIn != null && !anchorDateIn.isBlank())
          ? anchorDateIn : LocalDate.now(zone).toString();
      String fromDate = LocalDate.parse(toDate).minusDays(daysBack).toString();

      List<Map<String, Object>> orders = jdbc.queryForList(
          "SELECT id, status, total_paise, tax_paise, refund_amount_paise, paid_at FROM orders "
              + "WHERE tenant_id = ? AND token_date >= ? AND token_date <= ? "
              + "AND status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED')",
          tid, fromDate, toDate);

      int totalOrders = 0;
      int grossRev = 0;
      int tax = 0;
      int cancelled = 0;
      int refunded = 0;
      int[] hourCounts = new int[24];

      for (Map<String, Object> r : orders) {
        if ("CANCELLED".equals(r.get("status"))) {
          cancelled++;
          refunded += num(r.get("refund_amount_paise"));
        } else {
          totalOrders++;
          grossRev += num(r.get("total_paise"));
          tax += num(r.get("tax_paise"));
          Instant paidAt = TenantService.parseDbTimestamp(r.get("paid_at"));
          if (paidAt != null) {
            int hour = ZonedDateTime.ofInstant(paidAt, zone).getHour();
            hourCounts[hour]++;
          }
        }
      }

      List<Map<String, Object>> peakHours = new ArrayList<>(24);
      for (int h = 0; h < 24; h++) {
        peakHours.add(Map.of("hour", h, "count", hourCounts[h]));
      }

      List<Map<String, Object>> paySplit = jdbc.queryForList(
          "SELECT p.provider, COUNT(*) AS cnt, COALESCE(SUM(p.amount_paise), 0) AS amt "
              + "FROM payments p JOIN orders o ON o.id = p.order_id "
              + "WHERE o.tenant_id = ? AND o.token_date >= ? AND o.token_date <= ? "
              + "AND p.status IN ('CAPTURED', 'REFUNDED') GROUP BY p.provider",
          tid, fromDate, toDate).stream().map(r -> Map.<String, Object>of(
              "provider", r.get("provider"),
              "count", num(r.get("cnt")),
              "amountPaise", num(r.get("amt")))).toList();

      List<Map<String, Object>> topItems = jdbc.queryForList(
          "SELECT oi.item_name, SUM(oi.quantity) AS qty, SUM(oi.line_total_paise) AS rev "
              + "FROM order_items oi JOIN orders o ON o.id = oi.order_id "
              + "WHERE o.tenant_id = ? AND o.token_date >= ? AND o.token_date <= ? "
              + "AND o.status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED') "
              + "GROUP BY oi.item_name ORDER BY qty DESC LIMIT 10",
          tid, fromDate, toDate).stream().map(r -> Map.<String, Object>of(
              "itemName", r.get("item_name"),
              "quantity", num(r.get("qty")),
              "revenuePaise", num(r.get("rev")))).toList();

      Map<String, Object> report = new LinkedHashMap<>();
      report.put("range", range);
      report.put("fromDate", fromDate);
      report.put("toDate", toDate);
      report.put("totalOrders", totalOrders);
      report.put("grossRevenuePaise", grossRev);
      report.put("taxCollectedPaise", tax);
      report.put("cancelledOrders", cancelled);
      report.put("refundedPaise", refunded);
      report.put("paymentMethodSplit", paySplit);
      report.put("peakHours", peakHours);
      report.put("topItems", topItems);
      return report;
    });
  }

  public Map<String, Object> getOwnerAnalytics(String tenantIdIn) {
    String tid = tenantIdIn != null ? tenantIdIn : DatabaseSeeder.DEFAULT_TENANT_ID;
    String today = db.withTenantTransaction(tid,
        jdbc -> LocalDate.now(ZoneId.of(orderService.fetchTenantOrderConfig(jdbc, tid).timezone())).toString());
    Map<String, Object> daily = getSalesReport(tid, "daily", today);
    Map<String, Object> weekly = getSalesReport(tid, "weekly", today);
    Map<String, Object> monthly = getSalesReport(tid, "monthly", today);

    return db.withTenantTransaction(tid, jdbc -> {
      List<Map<String, Object>> preps = jdbc.queryForList(
          "SELECT paid_at, ready_at FROM orders WHERE tenant_id = ? AND paid_at IS NOT NULL "
              + "AND ready_at IS NOT NULL ORDER BY created_at DESC LIMIT 200",
          tid);
      long totalMs = 0;
      int cnt = 0;
      for (Map<String, Object> r : preps) {
        Instant p = TenantService.parseDbTimestamp(r.get("paid_at"));
        Instant rd = TenantService.parseDbTimestamp(r.get("ready_at"));
        if (p != null && rd != null) {
          long diff = rd.toEpochMilli() - p.toEpochMilli();
          if (diff >= 0 && diff < 3L * 3600L * 1000L) {
            totalMs += diff;
            cnt++;
          }
        }
      }
      Integer failedPrints = jdbc.queryForObject(
          "SELECT COUNT(*) FROM print_jobs WHERE tenant_id = ? AND status = 'FAILED'",
          Integer.class, tid);

      Map<String, Object> out = new LinkedHashMap<>();
      out.put("todayRevenuePaise", daily.get("grossRevenuePaise"));
      out.put("weekRevenuePaise", weekly.get("grossRevenuePaise"));
      out.put("monthRevenuePaise", monthly.get("grossRevenuePaise"));
      out.put("todayOrders", daily.get("totalOrders"));
      out.put("avgPrepMinutesActual", cnt > 0 ? Math.round((totalMs / (double) cnt / 60000.0) * 10.0) / 10.0 : null);
      out.put("failedPrintsCount", failedPrints != null ? failedPrints : 0);
      out.put("cancelledOrdersCount", monthly.get("cancelledOrders"));
      out.put("hourlyHeatmap", weekly.get("peakHours"));
      out.put("topItems", monthly.get("topItems"));
      out.put("paymentSplit", monthly.get("paymentMethodSplit"));
      return out;
    });
  }

  @SuppressWarnings("unchecked")
  public String exportSalesCsv(Map<String, Object> report) {
    List<String> lines = new ArrayList<>();
    lines.add("Section,Key,Count,Amount_INR");
    lines.add("Summary,Period (" + report.get("fromDate") + " to " + report.get("toDate") + "),"
        + report.get("totalOrders") + "," + inr(num(report.get("grossRevenuePaise"))));
    lines.add("Summary,Tax Collected,," + inr(num(report.get("taxCollectedPaise"))));
    lines.add("Summary,Cancelled & Refunded," + report.get("cancelledOrders") + ","
        + inr(num(report.get("refundedPaise"))));
    for (Map<String, Object> p : (List<Map<String, Object>>) report.get("paymentMethodSplit")) {
      lines.add("PaymentSplit," + csvEscape(String.valueOf(p.get("provider"))) + ","
          + p.get("count") + "," + inr(num(p.get("amountPaise"))));
    }
    for (Map<String, Object> item : (List<Map<String, Object>>) report.get("topItems")) {
      lines.add("TopItem," + csvEscape(String.valueOf(item.get("itemName"))) + ","
          + item.get("quantity") + "," + inr(num(item.get("revenuePaise"))));
    }
    for (Map<String, Object> h : (List<Map<String, Object>>) report.get("peakHours")) {
      int c = num(h.get("count"));
      if (c > 0) {
        lines.add(String.format(Locale.ROOT, "PeakHour,%02d:00,%d,", num(h.get("hour")), c));
      }
    }
    return String.join("\n", lines);
  }

  public static String csvEscape(String raw) {
    String s = raw != null ? raw : "";
    if (!s.isEmpty() && "=+-@\t\r".indexOf(s.charAt(0)) >= 0) {
      s = "'" + s;
    }
    if (s.contains(",") || s.contains("\"") || s.contains("\n") || s.contains("\r")) {
      return "\"" + s.replace("\"", "\"\"") + "\"";
    }
    return s;
  }

  private int num(Object v) {
    return v instanceof Number n ? n.intValue() : 0;
  }

  private String inr(int paise) {
    return String.format(Locale.ROOT, "%.2f", paise / 100.0);
  }
}
