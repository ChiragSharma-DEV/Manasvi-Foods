package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.security.AuthGuard;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ObservabilityController {

  private final DbClient db;
  private final AppProperties props;
  private final AuthGuard authGuard;
  private final Instant startedAt = Instant.now();

  public ObservabilityController(DbClient db, AppProperties props, AuthGuard authGuard) {
    this.db = db;
    this.props = props;
    this.authGuard = authGuard;
  }

  @GetMapping("/metrics")
  public ResponseEntity<?> metrics(
      @RequestParam(value = "format", required = false) String format, HttpServletRequest req) {
    if (props.isProduction()) {
      authGuard.requireStaff(req, "OWNER", "MANAGER", "SUPER_ADMIN");
    }
    try {
      Map<String, Integer> stats = db.withTransaction(jdbc -> {
        Integer orders = jdbc.queryForObject(
            "SELECT COUNT(*) FROM orders WHERE status != 'PENDING_PAYMENT'", Integer.class);
        Integer pending = jdbc.queryForObject(
            "SELECT COUNT(*) FROM print_jobs WHERE status = 'PENDING'", Integer.class);
        Integer failed = jdbc.queryForObject(
            "SELECT COUNT(*) FROM print_jobs WHERE status = 'FAILED'", Integer.class);
        return Map.of(
            "totalOrders", orders != null ? orders : 0,
            "pendingPrintJobs", pending != null ? pending : 0,
            "failedPrintJobs", failed != null ? failed : 0);
      });
      long uptime = Math.max(0L, Instant.now().getEpochSecond() - startedAt.getEpochSecond());

      if ("json".equalsIgnoreCase(format)) {
        return ResponseEntity.ok(Map.of(
            "totalOrders", stats.get("totalOrders"),
            "pendingPrintJobs", stats.get("pendingPrintJobs"),
            "failedPrintJobs", stats.get("failedPrintJobs"),
            "uptimeSeconds", uptime));
      }

      String body = String.join("\n",
          "# HELP mf_orders_confirmed_total Total confirmed/paid/active orders",
          "# TYPE mf_orders_confirmed_total gauge",
          "mf_orders_confirmed_total " + stats.get("totalOrders"),
          "# HELP mf_print_jobs_pending Current pending print jobs",
          "# TYPE mf_print_jobs_pending gauge",
          "mf_print_jobs_pending " + stats.get("pendingPrintJobs"),
          "# HELP mf_print_jobs_failed Current failed print jobs",
          "# TYPE mf_print_jobs_failed gauge",
          "mf_print_jobs_failed " + stats.get("failedPrintJobs"),
          "# HELP mf_process_uptime_seconds Backend uptime in seconds",
          "# TYPE mf_process_uptime_seconds gauge",
          "mf_process_uptime_seconds " + uptime);
      return ResponseEntity.ok()
          .contentType(MediaType.parseMediaType("text/plain; version=0.0.4; charset=utf-8"))
          .body(body);
    } catch (Exception ex) {
      String msg = props.isProduction() ? "Metrics unavailable" : ex.getMessage();
      return ResponseEntity.internalServerError()
          .body(Map.of("error", "METRICS_ERROR", "message", msg != null ? msg : "Metrics error"));
    }
  }
}
