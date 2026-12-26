package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.security.AuthGuard;
import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class OpenApiController {

  private final AppProperties props;
  private final AuthGuard authGuard;

  public OpenApiController(AppProperties props, AuthGuard authGuard) {
    this.props = props;
    this.authGuard = authGuard;
  }

  @GetMapping("/api/openapi.json")
  public Map<String, Object> openApiSpec(HttpServletRequest req) {
    if (props.isProduction()) {
      authGuard.requireStaff(req, "OWNER", "MANAGER", "SUPER_ADMIN");
    }
    return buildSpec("http://localhost:4000");
  }

  @GetMapping(value = "/api/docs", produces = MediaType.TEXT_HTML_VALUE)
  public ResponseEntity<String> docs(HttpServletRequest req) {
    if (props.isProduction()) {
      authGuard.requireStaff(req, "OWNER", "MANAGER", "SUPER_ADMIN");
    }
    String html = """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <title>Manasvi Foods API Docs (OpenAPI 3.0)</title>
          <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
        </head>
        <body>
          <div id="swagger-ui"></div>
          <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
          <script>
            window.onload = function () {
              window.ui = SwaggerUIBundle({ url: '/api/openapi.json', dom_id: '#swagger-ui' });
            };
          </script>
        </body>
        </html>""";
    return ResponseEntity.ok()
        .contentType(MediaType.parseMediaType("text/html; charset=utf-8"))
        .body(html);
  }

  private Map<String, Object> buildSpec(String serverUrl) {
    Map<String, Object> paths = new LinkedHashMap<>();
    paths.put("/healthz", Map.of("get", op("Liveness probe", "Observability", "200", "Alive")));
    paths.put("/readyz", Map.of("get", op("Readiness probe (checks DB connectivity)", "Observability", "200", "Ready")));
    paths.put("/metrics", Map.of("get", op("Prometheus / JSON operational metrics", "Observability", "200", "Metrics output")));
    paths.put("/api/health", Map.of("get", op("Public tenant & payment mode config", "Public", "200", "OK")));
    paths.put("/api/menu", Map.of(
        "get", op("List tenant menu items", "Menu", "200", "Menu items"),
        "post", opSecured("Create menu item (Manager/Owner)", "Menu", "BearerAuth", "201", "Created")));
    paths.put("/api/menu/{id}", Map.of(
        "patch", opSecured("Update menu item / stock / availability", "Menu", "BearerAuth", "200", "Updated")));
    paths.put("/api/slots", Map.of("get", op("List active pickup time slots & remaining capacity", "Orders", "200", "Slots list")));
    paths.put("/api/display", Map.of("get", op("Public TV display board (Preparing & Ready tokens)", "Display", "200", "Display data")));
    paths.put("/api/orders/estimate", Map.of("get", op("Queue wait-time estimate", "Orders", "200", "Estimate")));
    paths.put("/api/orders", Map.of("post", op("Create order (atomic stock decrement + slot reservation + server pricing)", "Orders", "201", "Order created")));
    paths.put("/api/orders/{id}", Map.of("get", op("Get order status, coupons, and GST breakup", "Orders", "200", "Order details")));
    paths.put("/api/orders/{id}/cancel", Map.of("post", op("Student cancel & refund before PREPARING (idempotent)", "Orders", "200", "Cancelled/refunded")));
    paths.put("/api/orders/{id}/handover", Map.of("post", op("Mark instant no-coupon order DONE (handed over by staff on student phone)", "Orders", "200", "Handed over")));
    paths.put("/api/payments/confirm", Map.of("post", op("Verify client payment signature & confirm order", "Payments", "200", "Confirmed")));
    paths.put("/api/payments/webhook", Map.of("post", op("Razorpay HMAC-verified idempotent webhook", "Payments", "200", "Processed")));
    paths.put("/api/student/otp/request", Map.of("post", op("Request phone OTP for student sign-in", "Student", "200", "OTP sent")));
    paths.put("/api/student/otp/verify", Map.of("post", op("Verify student OTP & issue session token", "Student", "200", "Signed in")));
    paths.put("/api/student/orders", Map.of("get", op("List authenticated student order history", "Student", "200", "Orders list")));
    paths.put("/api/auth/login", Map.of("post", op("Staff/Manager/Owner/SuperAdmin login with lockout & httpOnly refresh cookie", "Auth", "200", "Logged in")));
    paths.put("/api/auth/refresh", Map.of("post", op("Rotate httpOnly refresh token & issue new access JWT", "Auth", "200", "Refreshed")));
    paths.put("/api/auth/logout", Map.of("post", op("Revoke refresh token & clear auth cookies", "Auth", "200", "Logged out")));
    paths.put("/api/staff/queue", Map.of("get", opSecured("Live Kanban queue for today", "Staff", "BearerAuth", "200", "Queue orders")));
    paths.put("/api/staff/orders/cash", Map.of("post", opSecured("Create cash order (atomic token + 2 coupons + print jobs)", "Staff", "BearerAuth", "201", "Created")));
    paths.put("/api/staff/orders/{id}/status", Map.of("patch", opSecured("Move order PAID -> PREPARING -> READY -> COLLECTED", "Staff", "BearerAuth", "200", "Updated")));
    paths.put("/api/staff/orders/{id}/cancel", Map.of("post", opSecured("Staff/Manager cancel & refund order + invalidate coupons", "Staff", "BearerAuth", "200", "Refunded")));
    paths.put("/api/staff/collect", Map.of("post", opSecured("Atomic order collection by Student QR / Token # / Order ID", "Staff", "BearerAuth", "200", "Collected")));
    paths.put("/api/staff/reports", Map.of("get", opSecured("Daily/Weekly/Monthly GST & sales report", "Reports", "BearerAuth", "200", "Report")));
    paths.put("/api/staff/reports/export.csv", Map.of("get", opSecured("Download sales report as CSV", "Reports", "BearerAuth", "200", "CSV file")));
    paths.put("/api/staff/analytics", Map.of("get", opSecured("Owner analytics (revenue, rush-hour heatmap, avg prep time)", "Reports", "BearerAuth", "200", "Analytics")));
    paths.put("/api/staff/audit-logs", Map.of("get", opSecured("View security & operations audit trail", "Admin", "BearerAuth", "200", "Audit logs")));
    paths.put("/api/tenant/settings", Map.of(
        "get", opSecured("Get canteen tenant settings", "SaaS Tenant", "BearerAuth", "200", "Settings"),
        "patch", opSecured("Update branding, GST, prep time, encrypted payment keys", "SaaS Tenant", "BearerAuth", "200", "Updated")));
    paths.put("/api/platform/tenants", Map.of(
        "get", opSecured("List all canteen tenants (SUPER_ADMIN)", "Platform", "BearerAuth", "200", "Tenants"),
        "post", opSecured("Provision a new canteen tenant (SUPER_ADMIN)", "Platform", "BearerAuth", "201", "Created")));
    paths.put("/api/print-agent/heartbeat", Map.of("post", opSecured("Record per-tenant print agent heartbeat", "Print Agent", "PrintAgentKey", "200", "OK")));
    paths.put("/api/print-agent/jobs/claim", Map.of("post", opSecured("Claim next pending print job for tenant", "Print Agent", "PrintAgentKey", "200", "Job or null")));

    Map<String, Object> spec = new LinkedHashMap<>();
    spec.put("openapi", "3.0.3");
    spec.put("info", Map.of(
        "title", "Manasvi Foods — Canteen SaaS & Thermal Coupon API",
        "version", "2.0.0",
        "description", "Multi-tenant canteen ordering, atomic daily token generation, dual thermal coupon printing, GST billing, pickup slots, and analytics API (Spring Boot)."));
    spec.put("servers", List.of(Map.of("url", serverUrl)));
    spec.put("components", Map.of(
        "securitySchemes", Map.of(
            "BearerAuth", Map.of("type", "http", "scheme", "bearer", "bearerFormat", "JWT"),
            "PrintAgentKey", Map.of("type", "apiKey", "in", "header", "name", "X-Print-Agent-Key")),
        "parameters", Map.of(
            "TenantSlugHeader", Map.of(
                "name", "X-Tenant-Slug",
                "in", "header",
                "required", false,
                "schema", Map.of("type", "string", "default", "manasvi-foods"),
                "description", "Optional tenant slug for multi-tenant scoping (defaults to manasvi-foods)"))));
    spec.put("paths", paths);
    return spec;
  }

  private Map<String, Object> op(String summary, String tag, String status, String desc) {
    return Map.of(
        "summary", summary,
        "tags", List.of(tag),
        "responses", Map.of(status, Map.of("description", desc)));
  }

  private Map<String, Object> opSecured(
      String summary, String tag, String scheme, String status, String desc) {
    return Map.of(
        "summary", summary,
        "tags", List.of(tag),
        "security", List.of(Map.of(scheme, List.of())),
        "responses", Map.of(status, Map.of("description", desc)));
  }
}
