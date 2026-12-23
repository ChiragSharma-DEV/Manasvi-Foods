package com.manasvifoods.canteen;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.service.OrderFulfillmentService;
import com.manasvifoods.canteen.service.OrderService;
import com.manasvifoods.canteen.service.OrderService.OrderItemInput;
import com.manasvifoods.canteen.service.PaymentAdapter;
import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class PaymentAndRefundIntegrationTest {

  static final AtomicInteger refundCallCount = new AtomicInteger(0);

  @TestConfiguration
  static class CountingPaymentConfig {
    @Bean
    @Primary
    PaymentAdapter countingPaymentAdapter(AppProperties props, ObjectMapper mapper) {
      return new PaymentAdapter() {
        @Override public String providerName() { return "MOCK"; }
        @Override public boolean isMock() { return true; }
        @Override public String signMockCheckout(String gwOrdId, String gwPayId) {
          return CryptoUtils.hmacSha256Hex("mock-payment-secret", gwOrdId + "|" + gwPayId);
        }
        @Override public GatewayOrder createOrder(String orderId, int amountPaise, String currency, String receipt) {
          return new GatewayOrder("MOCK", "order_mock_" + java.util.UUID.randomUUID().toString().replace("-", "").substring(0, 16), amountPaise, currency, null);
        }
        @Override public boolean verifyClientPayment(String gwOrdId, String gwPayId, String sig) {
          return CryptoUtils.timingSafeEqual(signMockCheckout(gwOrdId, gwPayId), sig);
        }
        @Override public boolean verifyWebhookSignature(byte[] rawBody, String sig) {
          return CryptoUtils.timingSafeEqual(CryptoUtils.hmacSha256Hex("mock-payment-secret", new String(rawBody, StandardCharsets.UTF_8)), sig);
        }
        @Override public WebhookEvent parseWebhookEvent(byte[] rawBody) {
          try {
            String raw = new String(rawBody, StandardCharsets.UTF_8);
            JsonNode root = mapper.readTree(raw);
            JsonNode ent = root.path("payload").path("payment").path("entity");
            String ev = root.path("event").asText("unknown");
            String status = ("payment.captured".equals(ev) || "order.paid".equals(ev)) ? "CAPTURED" : "IGNORED";
            return new WebhookEvent(ev, ent.path("order_id").asText(""), ent.path("id").asText(""), ent.path("amount").asInt(0), status, raw);
          } catch (Exception e) { throw new IllegalArgumentException(e); }
        }
        @Override public RefundResult refundPayment(String gwPayId, int amt, String reason) {
          refundCallCount.incrementAndGet();
          return new RefundResult("rfnd_test_" + refundCallCount.get(), amt, "PROCESSED");
        }
      };
    }
  }

  @TempDir static Path tempDir;

  @DynamicPropertySource
  static void props(DynamicPropertyRegistry reg) {
    reg.add("manasvi.db-client", () -> "sqlite");
    reg.add("manasvi.sqlite-path", () -> tempDir.resolve("m4-test.db").toString());
    reg.add("manasvi.rate-limit-max", () -> "5000");
    reg.add("manasvi.auth-rate-limit-max", () -> "500");
  }

  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper mapper;
  @Autowired AppProperties appProperties;
  @Autowired DbClient db;
  @Autowired OrderService orderService;
  @Autowired OrderFulfillmentService fulfillmentService;

  @Test
  void concurrency300PaymentsAnd60DuplicateWebhooksProduceZeroDuplicates() throws Exception {
    String itemId = db.jdbc().queryForObject(
        "SELECT id FROM menu_items WHERE remaining_stock IS NULL LIMIT 1", String.class);
    String testDate = "2099-01-15";

    List<String[]> created = new ArrayList<>();
    for (int i = 0; i < 300; i++) {
      Map<String, Object> ord = orderService.createOrder(
          "tenant_manasvi", null, "Student " + i, null, null, List.of(new OrderItemInput(itemId, 1)));
      @SuppressWarnings("unchecked")
      Map<String, Object> pay = (Map<String, Object>) ord.get("payment");
      created.add(new String[] {String.valueOf(ord.get("id")), String.valueOf(pay.get("gatewayOrderId")), "pay_c_" + i});
    }

    ExecutorService pool = Executors.newFixedThreadPool(32);
    CountDownLatch gate = new CountDownLatch(1);
    List<Future<Map<String, Object>>> futures = new ArrayList<>();
    for (int i = 0; i < 300; i++) {
      String[] c = created.get(i);
      futures.add(pool.submit(() -> {
        gate.await();
        return fulfillmentService.confirmPayment("tenant_manasvi", c[1], c[2], null, null, testDate);
      }));
    }
    // Add 60 duplicate webhooks targeting the first 60 orders concurrently
    for (int i = 0; i < 60; i++) {
      String[] c = created.get(i);
      futures.add(pool.submit(() -> {
        gate.await();
        return fulfillmentService.confirmPayment("tenant_manasvi", c[1], c[2], null, null, testDate);
      }));
    }
    gate.countDown();

    int confirmed = 0;
    int duplicates = 0;
    for (Future<Map<String, Object>> f : futures) {
      Map<String, Object> res = f.get();
      if (Boolean.TRUE.equals(res.get("alreadyConfirmed"))) duplicates++;
      else confirmed++;
    }
    pool.shutdown();

    assertThat(confirmed).isEqualTo(300);
    assertThat(duplicates).isEqualTo(60);

    List<Integer> tokens = db.jdbc().queryForList(
        "SELECT token_no FROM orders WHERE token_date = ? ORDER BY token_no ASC",
        Integer.class, testDate);
    Set<Integer> uniqueTokens = new HashSet<>(tokens);
    assertThat(tokens).hasSize(300);
    assertThat(uniqueTokens).hasSize(300);
    assertThat(Collections.min(tokens)).isEqualTo(1);
    assertThat(Collections.max(tokens)).isEqualTo(300);

    Integer coupons = db.jdbc().queryForObject(
        "SELECT COUNT(*) FROM coupons WHERE token_date = ?", Integer.class, testDate);
    Integer jobs = db.jdbc().queryForObject(
        "SELECT COUNT(*) FROM print_jobs WHERE order_id IN (SELECT id FROM orders WHERE token_date = ?)",
        Integer.class, testDate);
    assertThat(coupons).isEqualTo(600);
    assertThat(jobs).isEqualTo(600);

    // Daily counter resets on a new date
    Map<String, Object> nextDay = orderService.createOrder(
        "tenant_manasvi", null, "Next Day", null, null, List.of(new OrderItemInput(itemId, 1)));
    @SuppressWarnings("unchecked")
    String nextGw = String.valueOf(((Map<String, Object>) nextDay.get("payment")).get("gatewayOrderId"));
    Map<String, Object> nextPaid = fulfillmentService.confirmPayment(
        "tenant_manasvi", nextGw, "pay_next_day_1", null, null, "2099-01-16");
    @SuppressWarnings("unchecked")
    Map<String, Object> nextOrd = (Map<String, Object>) nextPaid.get("order");
    assertThat(((Number) nextOrd.get("tokenNo")).intValue()).isEqualTo(1);
  }

  @Test
  void webhooksAutoRefundsCsrfCancelAndThermalAsciiSanitization() throws Exception {
    String adminLogin = mockMvc.perform(post("/api/auth/login")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"admin\",\"password\":\"" + appProperties.getAdminDefaultPassword() + "\"}"))
        .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    String adminToken = mapper.readTree(adminLogin).get("token").asText();

    String unlimitedId = db.jdbc().queryForObject(
        "SELECT id FROM menu_items WHERE remaining_stock IS NULL LIMIT 1", String.class);

    // 1. Webhook signature & amount mismatch check
    Map<String, Object> ord1 = orderService.createOrder(
        "tenant_manasvi", null, "आरव शर्मा", null, null, List.of(new OrderItemInput(unlimitedId, 1)));
    @SuppressWarnings("unchecked")
    String gw1 = String.valueOf(((Map<String, Object>) ord1.get("payment")).get("gatewayOrderId"));
    String ord1Id = String.valueOf(ord1.get("id"));
    int amt1 = ((Number) ord1.get("totalPaise")).intValue();

    String badPayload = "{\"event\":\"payment.captured\",\"payload\":{\"payment\":{\"entity\":{\"id\":\"pay_wh_bad\",\"order_id\":\""
        + gw1 + "\",\"amount\":" + (amt1 + 100) + "}}}}";
    mockMvc.perform(post("/api/payments/webhook")
            .contentType(MediaType.APPLICATION_JSON)
            .content(badPayload))
        .andExpect(status().isUnauthorized());

    String badSig = CryptoUtils.hmacSha256Hex("mock-payment-secret", badPayload);
    mockMvc.perform(post("/api/payments/webhook")
            .contentType(MediaType.APPLICATION_JSON)
            .header("X-Razorpay-Signature", badSig)
            .content(badPayload))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.error").value("AMOUNT_MISMATCH"));

    // Valid webhook succeeds & thermal payload contains pure ASCII only (no Hindi chars)
    String okPayload = "{\"event\":\"payment.captured\",\"payload\":{\"payment\":{\"entity\":{\"id\":\"pay_wh_ok\",\"order_id\":\""
        + gw1 + "\",\"amount\":" + amt1 + "}}}}";
    String okSig = CryptoUtils.hmacSha256Hex("mock-payment-secret", okPayload);
    mockMvc.perform(post("/api/payments/webhook")
            .contentType(MediaType.APPLICATION_JSON)
            .header("X-Razorpay-Signature", okSig)
            .content(okPayload))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.alreadyConfirmed").value(false));

    List<String> payloads = db.jdbc().queryForList(
        "SELECT payload_json FROM print_jobs WHERE order_id = ?", String.class, ord1Id);
    assertThat(payloads).hasSize(2);
    for (String p : payloads) {
      assertThat(StandardCharsets.US_ASCII.newEncoder().canEncode(p)).isTrue();
    }

    // 2. Late payment auto-refund concurrency (10 concurrent webhooks -> 1 gateway refund)
    refundCallCount.set(0);
    MvcResult lateOrdRes = mockMvc.perform(post("/api/orders")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"studentName\":\"Late Pay\",\"items\":[{\"menuItemId\":\"" + unlimitedId + "\",\"quantity\":1}]}"))
        .andExpect(status().isCreated()).andReturn();
    JsonNode lateJson = mapper.readTree(lateOrdRes.getResponse().getContentAsString());
    String lateOrdId = lateJson.get("order").get("id").asText();
    String lateGwId = lateJson.get("order").get("payment").get("gatewayOrderId").asText();
    Cookie[] lateCookies = lateOrdRes.getResponse().getCookies();
    String lateCsrf = findCookie(lateCookies, "mf_csrf_token").getValue();

    // Cookie-only cancel WITHOUT CSRF rejected
    mockMvc.perform(post("/api/orders/" + lateOrdId + "/cancel")
            .cookie(lateCookies)
            .contentType(MediaType.APPLICATION_JSON).content("{}"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.error").value("CSRF_INVALID"));

    // Cookie-only cancel WITH CSRF succeeds
    mockMvc.perform(post("/api/orders/" + lateOrdId + "/cancel")
            .cookie(lateCookies)
            .header("X-CSRF-Token", lateCsrf)
            .contentType(MediaType.APPLICATION_JSON).content("{\"reason\":\"Timeout\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.status").value("CANCELLED"));

    ExecutorService refundPool = Executors.newFixedThreadPool(10);
    CountDownLatch refundGate = new CountDownLatch(1);
    List<Future<Integer>> rf = new ArrayList<>();
    for (int i = 0; i < 10; i++) {
      rf.add(refundPool.submit(() -> {
        refundGate.await();
        return mockMvc.perform(post("/api/payments/mock-complete")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"gatewayOrderId\":\"" + lateGwId + "\"}"))
            .andReturn().getResponse().getStatus();
      }));
    }
    refundGate.countDown();
    for (Future<Integer> f : rf) {
      f.get();
    }
    refundPool.shutdown();
    assertThat(refundCallCount.get()).isEqualTo(1);

    // 3. Item manually marked unavailable before payment capture -> auto-refund
    MvcResult itemRes = mockMvc.perform(post("/api/menu")
            .header("Authorization", "Bearer " + adminToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"name\":\"AutoRefund Dish\",\"category\":\"Snacks\",\"pricePaise\":4000}"))
        .andExpect(status().isCreated()).andReturn();
    String dishId = mapper.readTree(itemRes.getResponse().getContentAsString()).get("item").get("id").asText();

    MvcResult soldOrd = mockMvc.perform(post("/api/orders")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"studentName\":\"SoldOut Test\",\"items\":[{\"menuItemId\":\"" + dishId + "\",\"quantity\":1}]}"))
        .andExpect(status().isCreated()).andReturn();
    String soldGwId = mapper.readTree(soldOrd.getResponse().getContentAsString())
        .get("order").get("payment").get("gatewayOrderId").asText();

    mockMvc.perform(patch("/api/menu/" + dishId)
            .header("Authorization", "Bearer " + adminToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"isAvailable\":false}"))
        .andExpect(status().isOk());

    mockMvc.perform(post("/api/payments/mock-complete")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"gatewayOrderId\":\"" + soldGwId + "\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.status").value("CANCELLED"))
        .andExpect(jsonPath("$.order.refundStatus").value("REFUNDED"));
  }

  private Cookie findCookie(Cookie[] cookies, String name) {
    if (cookies == null) return null;
    for (Cookie c : cookies) {
      if (name.equals(c.getName())) return c;
    }
    return null;
  }
}
