package com.manasvifoods.canteen;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.service.RealtimeBus;
import jakarta.servlet.http.Cookie;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class StaffPrintSseAndReportsIntegrationTest {

  @TempDir static Path tempDir;

  @DynamicPropertySource
  static void props(DynamicPropertyRegistry reg) {
    reg.add("manasvi.db-client", () -> "sqlite");
    reg.add("manasvi.sqlite-path", () -> tempDir.resolve("m5-test.db").toString());
    reg.add("manasvi.rate-limit-max", () -> "5000");
    reg.add("manasvi.auth-rate-limit-max", () -> "500");
  }

  @LocalServerPort int port;
  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper mapper;
  @Autowired AppProperties appProperties;
  @Autowired DbClient db;
  @Autowired RealtimeBus realtimeBus;

  private record LoginSession(String token, String csrf, Cookie accessCookie) {}

  private LoginSession login(String tenantSlug, String username, String password) throws Exception {
    var builder = post("/api/auth/login")
        .contentType(MediaType.APPLICATION_JSON)
        .content(mapper.writeValueAsString(Map.of("username", username, "password", password)));
    if (tenantSlug != null) {
      builder.header("X-Tenant-Slug", tenantSlug);
    }
    MvcResult res = mockMvc.perform(builder)
        .andExpect(status().isOk())
        .andReturn();
    JsonNode json = mapper.readTree(res.getResponse().getContentAsString());
    Cookie accessCookie = null;
    for (Cookie c : res.getResponse().getCookies()) {
      if ("mf_access_token".equals(c.getName())) {
        accessCookie = c;
      }
    }
    return new LoginSession(json.get("token").asText(), json.get("csrfToken").asText(), accessCookie);
  }

  private String pickMenuItemId() {
    return db.jdbc().queryForObject(
        "SELECT id FROM menu_items WHERE tenant_id = 'tenant_manasvi' AND remaining_stock IS NULL LIMIT 1",
        String.class);
  }

  @Test
  void cashOrderKanbanLifecycleNotificationAndConcurrentCollectionRace() throws Exception {
    LoginSession staff = login(null, "staff", appProperties.getStaffDefaultPassword());
    String itemId = pickMenuItemId();

    // 1. Staff cash order creates PAID order + token + 2 coupons + 2 PENDING print jobs
    MvcResult cashRes = mockMvc.perform(post("/api/staff/orders/cash")
            .header("Authorization", "Bearer " + staff.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "studentName", "Riya Walkin",
                "studentPhone", "+919876500111",
                "items", List.of(Map.of("menuItemId", itemId, "quantity", 2))))))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.order.status").value("PAID"))
        .andExpect(jsonPath("$.order.tokenNo").isNumber())
        .andExpect(jsonPath("$.order.coupons.length()").value(2))
        .andExpect(jsonPath("$.order.printJobs.length()").value(2))
        .andReturn();

    JsonNode order = mapper.readTree(cashRes.getResponse().getContentAsString()).get("order");
    String orderId = order.get("id").asText();
    int tokenNo = order.get("tokenNo").asInt();

    String orderQr = null;
    String collectQr = null;
    for (JsonNode c : order.get("coupons")) {
      if ("ORDER".equals(c.get("type").asText())) orderQr = c.get("qrCode").asText();
      if ("COLLECT".equals(c.get("type").asText())) collectQr = c.get("qrCode").asText();
    }
    assertThat(orderQr).isNotBlank();
    assertThat(collectQr).isNotBlank();

    // Queue shows the new order
    mockMvc.perform(get("/api/staff/queue").header("Authorization", "Bearer " + staff.token()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.orders[?(@.id=='" + orderId + "')]").isNotEmpty());

    // Verification lookup by token number works
    mockMvc.perform(get("/api/staff/verify").param("q", String.valueOf(tokenNo))
            .header("Authorization", "Bearer " + staff.token()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.id").value(orderId));

    // Collecting before READY returns 409 ORDER_NOT_READY
    mockMvc.perform(post("/api/staff/collect")
            .header("Authorization", "Bearer " + staff.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of("qrCode", collectQr))))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.error").value("ORDER_NOT_READY"));

    // 2. PAID -> PREPARING -> READY
    mockMvc.perform(patch("/api/staff/orders/" + orderId + "/status")
            .header("Authorization", "Bearer " + staff.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"status\":\"PREPARING\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.status").value("PREPARING"));

    mockMvc.perform(patch("/api/staff/orders/" + orderId + "/status")
            .header("Authorization", "Bearer " + staff.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"status\":\"READY\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.status").value("READY"));

    // Wait briefly for async notification_logs write
    Integer notifCount = 0;
    long deadline = System.currentTimeMillis() + 3000;
    while (System.currentTimeMillis() < deadline) {
      notifCount = db.jdbc().queryForObject(
          "SELECT COUNT(*) FROM notification_logs WHERE order_id = ?", Integer.class, orderId);
      if (notifCount != null && notifCount > 0) break;
      Thread.sleep(50);
    }
    assertThat(notifCount).isEqualTo(1);

    // Reject KITCHEN ORDER coupon for collection
    mockMvc.perform(post("/api/staff/collect")
            .header("Authorization", "Bearer " + staff.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of("qrCode", orderQr))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.error").value("WRONG_COUPON_TYPE"));

    // 3. Fire 10 concurrent collect requests on the COLLECT QR -> exactly 1 succeeds (200), 9 get 409 ALREADY_COLLECTED
    ExecutorService pool = Executors.newFixedThreadPool(10);
    CountDownLatch gate = new CountDownLatch(1);
    String finalCollectQr = collectQr;
    List<Future<Integer>> futures = new ArrayList<>();
    for (int i = 0; i < 10; i++) {
      futures.add(pool.submit(() -> {
        gate.await();
        return mockMvc.perform(post("/api/staff/collect")
                .header("Authorization", "Bearer " + staff.token())
                .contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsString(Map.of("qrCode", finalCollectQr))))
            .andReturn()
            .getResponse()
            .getStatus();
      }));
    }
    gate.countDown();

    int okCount = 0;
    int conflictCount = 0;
    for (Future<Integer> f : futures) {
      int sc = f.get();
      if (sc == 200) okCount++;
      else if (sc == 409) conflictCount++;
    }
    pool.shutdown();
    assertThat(okCount).isEqualTo(1);
    assertThat(conflictCount).isEqualTo(9);
  }

  @Test
  void printAgentAuthTenantIsolationStaleRecoveryBackoffRetryAndReprint() throws Exception {
    LoginSession superAdmin = login(null, "superadmin", appProperties.getSuperAdminDefaultPassword());
    LoginSession ownerA = login(null, "admin", appProperties.getAdminDefaultPassword());

    // Missing / invalid key rejected (AUD-003b)
    mockMvc.perform(post("/api/print-agent/jobs/claim"))
        .andExpect(status().isUnauthorized())
        .andExpect(jsonPath("$.error").value("MISSING_AGENT_KEY"));

    mockMvc.perform(post("/api/print-agent/jobs/claim")
            .header("X-Print-Agent-Key", "invalid-key-value"))
        .andExpect(status().isUnauthorized());

    // Create Tenant B + its own print agent
    String slugB = "print-b-" + Long.toHexString(System.nanoTime()).substring(0, 6);
    mockMvc.perform(post("/api/platform/tenants")
            .header("Authorization", "Bearer " + superAdmin.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "slug", slugB,
                "name", "Block B Print Canteen",
                "ownerUsername", "ownerb",
                "ownerPassword", "OwnerBStrong!1"))))
        .andExpect(status().isCreated());

    LoginSession ownerB = login(slugB, "ownerb", "OwnerBStrong!1");
    MvcResult agentBRes = mockMvc.perform(post("/api/tenant/print-agents")
            .header("Authorization", "Bearer " + ownerB.token())
            .header("X-Tenant-Slug", slugB)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"name\":\"Printer B\",\"paperWidth\":80}"))
        .andExpect(status().isCreated())
        .andReturn();
    String keyB = mapper.readTree(agentBRes.getResponse().getContentAsString()).get("apiKey").asText();

    // Ensure Tenant A has fresh cash order print jobs
    String itemId = pickMenuItemId();
    MvcResult cashRes = mockMvc.perform(post("/api/staff/orders/cash")
            .header("Authorization", "Bearer " + ownerA.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "studentName", "Print Test",
                "items", List.of(Map.of("menuItemId", itemId, "quantity", 1))))))
        .andExpect(status().isCreated())
        .andReturn();
    JsonNode orderA = mapper.readTree(cashRes.getResponse().getContentAsString()).get("order");
    String orderAId = orderA.get("id").asText();

    // Tenant B agent must NOT claim Tenant A's pending jobs
    mockMvc.perform(post("/api/print-agent/jobs/claim")
            .header("X-Print-Agent-Key", keyB))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.job").doesNotExist());

    // Claim job with Tenant A default key
    String keyA = appProperties.getPrintAgentDefaultKey();
    MvcResult claimRes = mockMvc.perform(post("/api/print-agent/jobs/claim")
            .header("X-Print-Agent-Key", keyA))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.job.id").isNotEmpty())
        .andExpect(jsonPath("$.job.status").value("PRINTING"))
        .andReturn();
    String jobId = mapper.readTree(claimRes.getResponse().getContentAsString()).get("job").get("id").asText();

    // Tenant B agent cannot mark Tenant A's job done
    mockMvc.perform(post("/api/print-agent/jobs/" + jobId + "/done")
            .header("X-Print-Agent-Key", keyB))
        .andExpect(status().isNotFound());

    // Stale recovery: set job updated_at to 120s ago
    String staleTime = Instant.now().minusSeconds(120).toString();
    db.jdbc().update("UPDATE print_jobs SET updated_at = ? WHERE id = ?", staleTime, jobId);

    // Tenant B heartbeat must NOT recover Tenant A's stale job
    mockMvc.perform(post("/api/print-agent/heartbeat")
            .header("X-Print-Agent-Key", keyB)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"status\":\"ONLINE\"}"))
        .andExpect(status().isOk());
    assertThat(db.jdbc().queryForObject("SELECT status FROM print_jobs WHERE id = ?", String.class, jobId))
        .isEqualTo("PRINTING");

    // Tenant A heartbeat MUST recover Tenant A's stale job to PENDING
    mockMvc.perform(post("/api/print-agent/heartbeat")
            .header("X-Print-Agent-Key", keyA)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"status\":\"ONLINE\"}"))
        .andExpect(status().isOk());
    assertThat(db.jdbc().queryForObject("SELECT status FROM print_jobs WHERE id = ?", String.class, jobId))
        .isEqualTo("PENDING");

    // Print agent status reports online=true for Tenant A
    mockMvc.perform(get("/api/staff/print-agent-status")
            .header("Authorization", "Bearer " + ownerA.token()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.online").value(true));

    // Re-claim and verify backoff -> FAILED at max_attempts
    db.jdbc().update("UPDATE print_jobs SET max_attempts = 2, attempts = 0, next_retry_at = ? WHERE id = ?",
        Instant.now().minusSeconds(5).toString(), jobId);
    // Force this job to be claimed first by pushing other pending jobs forward temporarily
    db.jdbc().update("UPDATE print_jobs SET next_retry_at = ? WHERE id != ? AND status = 'PENDING'",
        Instant.now().plusSeconds(3600).toString(), jobId);

    mockMvc.perform(post("/api/print-agent/jobs/claim").header("X-Print-Agent-Key", keyA))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.job.id").value(jobId));

    // First failure -> PENDING with attempts=1 and future next_retry_at
    mockMvc.perform(post("/api/print-agent/jobs/" + jobId + "/fail")
            .header("X-Print-Agent-Key", keyA)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"error\":\"Paper jam\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("PENDING"));

    String nextRetry = db.jdbc().queryForObject(
        "SELECT next_retry_at FROM print_jobs WHERE id = ?", String.class, jobId);
    assertThat(Instant.parse(nextRetry)).isAfter(Instant.now());

    // Advance next_retry_at, claim again, second failure -> FAILED
    db.jdbc().update("UPDATE print_jobs SET next_retry_at = ? WHERE id = ?",
        Instant.now().minusSeconds(1).toString(), jobId);
    mockMvc.perform(post("/api/print-agent/jobs/claim").header("X-Print-Agent-Key", keyA))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.job.id").value(jobId));
    mockMvc.perform(post("/api/print-agent/jobs/" + jobId + "/fail")
            .header("X-Print-Agent-Key", keyA)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"error\":\"Out of paper\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("FAILED"));

    // Staff retries FAILED job -> PENDING, attempts=0
    mockMvc.perform(post("/api/staff/print-jobs/" + jobId + "/retry")
            .header("Authorization", "Bearer " + ownerA.token()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.job.status").value("PENDING"))
        .andExpect(jsonPath("$.job.attempts").value(0));

    // Reprint creates 2 new print jobs atomically
    mockMvc.perform(post("/api/staff/orders/" + orderAId + "/reprint")
            .header("Authorization", "Bearer " + ownerA.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content("{}"))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.jobs.length()").value(2));

    // Claim & mark DONE sets printed_at on job and coupon
    mockMvc.perform(post("/api/print-agent/jobs/claim").header("X-Print-Agent-Key", keyA))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.job.id").value(jobId));
    mockMvc.perform(post("/api/print-agent/jobs/" + jobId + "/done")
            .header("X-Print-Agent-Key", keyA))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("DONE"));

    String couponId = db.jdbc().queryForObject(
        "SELECT coupon_id FROM print_jobs WHERE id = ?", String.class, jobId);
    assertThat(db.jdbc().queryForObject(
        "SELECT printed_at FROM coupons WHERE id = ?", String.class, couponId)).isNotBlank();
  }

  @Test
  void reportsCsvFormulaInjectionAnalyticsAuditLogsAndMetrics() throws Exception {
    LoginSession staff = login(null, "staff", appProperties.getStaffDefaultPassword());
    LoginSession owner = login(null, "admin", appProperties.getAdminDefaultPassword());

    // Add a menu item with a formula injection payload in the name (AUD-012)
    MvcResult menuRes = mockMvc.perform(post("/api/menu")
            .header("Authorization", "Bearer " + owner.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "name", "=HYPERLINK(\"http://evil.example\")",
                "category", "Snacks",
                "pricePaise", 2500,
                "isAvailable", true,
                "isVeg", true))))
        .andExpect(status().isCreated())
        .andReturn();
    String evilItemId = mapper.readTree(menuRes.getResponse().getContentAsString()).get("item").get("id").asText();

    // Place a cash order containing the malicious item name
    mockMvc.perform(post("/api/staff/orders/cash")
            .header("Authorization", "Bearer " + owner.token())
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "studentName", "CSV Check",
                "items", List.of(Map.of("menuItemId", evilItemId, "quantity", 1))))))
        .andExpect(status().isCreated());

    // STAFF gets 403 on owner/manager endpoints
    mockMvc.perform(get("/api/staff/reports").header("Authorization", "Bearer " + staff.token()))
        .andExpect(status().isForbidden());
    mockMvc.perform(get("/api/staff/analytics").header("Authorization", "Bearer " + staff.token()))
        .andExpect(status().isForbidden());
    mockMvc.perform(get("/api/staff/audit-logs").header("Authorization", "Bearer " + staff.token()))
        .andExpect(status().isForbidden());

    // OWNER gets 200 on summary, reports, analytics, audit-logs
    mockMvc.perform(get("/api/staff/summary").header("Authorization", "Bearer " + owner.token()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.summary.totalOrders").isNumber());

    mockMvc.perform(get("/api/staff/reports").param("range", "weekly")
            .header("Authorization", "Bearer " + owner.token()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.report.range").value("weekly"))
        .andExpect(jsonPath("$.report.peakHours.length()").value(24));

    // CSV formula injection neutralized with leading single quote
    MvcResult csvRes = mockMvc.perform(get("/api/staff/reports/export.csv")
            .param("range", "daily")
            .header("Authorization", "Bearer " + owner.token()))
        .andExpect(status().isOk())
        .andExpect(header().string("Content-Type", org.hamcrest.Matchers.containsString("text/csv")))
        .andReturn();
    assertThat(csvRes.getResponse().getContentAsString()).contains("'=HYPERLINK");

    mockMvc.perform(get("/api/staff/analytics").header("Authorization", "Bearer " + owner.token()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.analytics.todayOrders").isNumber());

    mockMvc.perform(get("/api/staff/audit-logs").header("Authorization", "Bearer " + owner.token()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.logs").isArray());

    // Metrics endpoint (Prometheus & JSON)
    MvcResult promRes = mockMvc.perform(get("/metrics"))
        .andExpect(status().isOk())
        .andReturn();
    assertThat(promRes.getResponse().getContentAsString())
        .contains("mf_orders_confirmed_total")
        .contains("mf_print_jobs_pending");

    mockMvc.perform(get("/metrics").param("format", "json"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.totalOrders").isNumber())
        .andExpect(jsonPath("$.uptimeSeconds").isNumber());

    // OpenAPI 3.0 spec & Swagger UI HTML
    mockMvc.perform(get("/api/openapi.json"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.openapi").value("3.0.3"))
        .andExpect(jsonPath("$.paths['/api/orders']").exists())
        .andExpect(jsonPath("$.paths['/api/staff/collect']").exists());

    mockMvc.perform(get("/api/docs"))
        .andExpect(status().isOk())
        .andExpect(header().string("Content-Type", org.hamcrest.Matchers.containsString("text/html")));
  }

  @Test
  void sseIsTenantScopedAndRestrictsPrintJobEventsToSameTenantStaff() throws Exception {
    LoginSession staff = login(null, "staff", appProperties.getStaffDefaultPassword());
    HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    ExecutorService readerPool = Executors.newFixedThreadPool(2);

    // 1. Public SSE stream for Tenant A
    HttpRequest pubReq = HttpRequest.newBuilder()
        .uri(URI.create("http://localhost:" + port + "/api/events"))
        .GET()
        .build();
    HttpResponse<InputStream> pubResp = client.send(pubReq, HttpResponse.BodyHandlers.ofInputStream());
    assertThat(pubResp.statusCode()).isEqualTo(200);
    BufferedReader pubReader = new BufferedReader(new InputStreamReader(pubResp.body(), StandardCharsets.UTF_8));

    // 2. Cookie-authenticated staff SSE stream for Tenant A
    HttpRequest staffReq = HttpRequest.newBuilder()
        .uri(URI.create("http://localhost:" + port + "/api/events"))
        .header("Cookie", "mf_access_token=" + staff.accessCookie().getValue())
        .GET()
        .build();
    HttpResponse<InputStream> staffResp = client.send(staffReq, HttpResponse.BodyHandlers.ofInputStream());
    assertThat(staffResp.statusCode()).isEqualTo(200);
    BufferedReader staffReader = new BufferedReader(new InputStreamReader(staffResp.body(), StandardCharsets.UTF_8));

    // Wait for initial ":connected" comment on both
    assertThat(pubReader.readLine()).contains("connected");
    assertThat(staffReader.readLine()).contains("connected");

    // Publish: (a) other tenant event, (b) Tenant A print_job.updated, (c) Tenant A menu.updated
    realtimeBus.publishMenuUpdated("tenant_other_isolated");
    realtimeBus.publishPrintJobUpdated("tenant_manasvi", "ord-secret-job");
    realtimeBus.publishMenuUpdated("tenant_manasvi");

    Future<String> pubFuture = readerPool.submit(() -> readNextDataLine(pubReader));
    Future<List<String>> staffFuture = readerPool.submit(() -> {
      List<String> lines = new ArrayList<>();
      lines.add(readNextDataLine(staffReader));
      lines.add(readNextDataLine(staffReader));
      return lines;
    });

    String pubEvent = pubFuture.get(5, TimeUnit.SECONDS);
    List<String> staffEvents = staffFuture.get(5, TimeUnit.SECONDS);

    // Public must NOT receive tenant_other_isolated or print_job.updated -> first event MUST be menu.updated
    assertThat(pubEvent).contains("\"type\":\"menu.updated\"").contains("\"tenantId\":\"tenant_manasvi\"");

    // Staff must NOT receive tenant_other_isolated, and MUST receive print_job.updated + menu.updated
    assertThat(staffEvents.get(0)).contains("\"type\":\"print_job.updated\"").contains("ord-secret-job");
    assertThat(staffEvents.get(1)).contains("\"type\":\"menu.updated\"");

    pubResp.body().close();
    staffResp.body().close();
    readerPool.shutdownNow();
  }

  private String readNextDataLine(BufferedReader reader) throws Exception {
    String line;
    while ((line = reader.readLine()) != null) {
      if (line.startsWith("data:")) {
        return line;
      }
    }
    return "";
  }
}
