package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.db.DbClient;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HealthController {

  private final DbClient db;
  private final AppProperties props;
  private final Instant startedAt = Instant.now();

  public HealthController(DbClient db, AppProperties props) {
    this.db = db;
    this.props = props;
  }

  @GetMapping("/healthz")
  public Map<String, Object> healthz() {
    long uptime = Math.max(0L, Instant.now().getEpochSecond() - startedAt.getEpochSecond());
    return Map.of(
        "status", "alive",
        "service", "manasvi-foods-backend-java",
        "uptimeSeconds", uptime);
  }

  @GetMapping("/readyz")
  public ResponseEntity<Map<String, Object>> readyz() {
    try {
      db.jdbc().queryForObject("SELECT 1", Integer.class);
      return ResponseEntity.ok(Map.of("status", "ready", "dbDialect", db.getDialect().wireName()));
    } catch (Exception ex) {
      String msg = props.isProduction() ? "Database unavailable" : ex.getMessage();
      return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
          .body(Map.of("status", "not_ready", "error", msg != null ? msg : "DB unavailable"));
    }
  }

  @GetMapping("/api/health")
  public Map<String, Object> apiHealth(
      @RequestHeader(value = "X-Tenant-Slug", required = false) String headerSlug,
      @RequestParam(value = "tenant", required = false) String querySlug) {
    Map<String, Object> tenant = loadPublicTenant(headerSlug, querySlug);
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("status", "ok");
    body.put("nodeEnv", props.getNodeEnv());
    body.put("dbDialect", db.getDialect().wireName());
    body.put("paymentProvider", props.getPaymentProvider().toUpperCase());
    body.put(
        "allowMockPayment",
        !props.isProduction() && "mock".equalsIgnoreCase(props.getPaymentProvider()));
    body.put("canteenName", tenant != null ? tenant.get("name") : props.getCanteenName());
    body.put("tenant", tenant);
    return body;
  }

  private Map<String, Object> loadPublicTenant(String headerSlug, String querySlug) {
    String key = (headerSlug != null && !headerSlug.isBlank())
        ? headerSlug.trim().toLowerCase()
        : (querySlug != null && !querySlug.isBlank()
            ? querySlug.trim().toLowerCase()
            : DatabaseSeeder.DEFAULT_TENANT_SLUG);
    List<Map<String, Object>> rows = db.jdbc().queryForList(
        "SELECT id, slug, name, logo_url, brand_color, gst_number, gst_rate_bps, avg_prep_minutes "
            + "FROM tenants WHERE slug = ? OR id = ? LIMIT 1",
        key,
        key);
    if (rows.isEmpty()) {
      return null;
    }
    Map<String, Object> r = rows.get(0);
    Map<String, Object> dto = new LinkedHashMap<>();
    dto.put("id", r.get("id"));
    dto.put("slug", r.get("slug"));
    dto.put("name", r.get("name"));
    dto.put("logoUrl", r.get("logo_url"));
    dto.put("brandColor", r.get("brand_color"));
    dto.put("gstNumber", r.get("gst_number"));
    dto.put("gstRateBps", ((Number) r.get("gst_rate_bps")).intValue());
    dto.put("avgPrepMinutes", ((Number) r.get("avg_prep_minutes")).intValue());
    return dto;
  }
}
