package com.manasvifoods.canteen;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DbClient;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class InstantOrderIntegrationTest {

  @TempDir static Path tempDir;

  @DynamicPropertySource
  static void props(DynamicPropertyRegistry reg) {
    reg.add("manasvi.db-client", () -> "sqlite");
    reg.add("manasvi.sqlite-path", () -> tempDir.resolve("instant-test.db").toString());
    reg.add("manasvi.rate-limit-max", () -> "2000");
    reg.add("manasvi.auth-rate-limit-max", () -> "200");
  }

  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper mapper;
  @Autowired AppProperties appProperties;
  @Autowired DbClient db;

  private String findMenuId(String nameLike) {
    return db.jdbc().queryForObject(
        "SELECT id FROM menu_items WHERE tenant_id = 'tenant_manasvi' AND LOWER(name) LIKE ? LIMIT 1",
        String.class, "%" + nameLike.toLowerCase() + "%");
  }

  private String loginStaff() throws Exception {
    MvcResult res = mockMvc.perform(post("/api/auth/login")
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "username", "staff", "password", appProperties.getStaffDefaultPassword()))))
        .andExpect(status().isOk())
        .andReturn();
    return mapper.readTree(res.getResponse().getContentAsString()).get("token").asText();
  }

  @Test
  void instantOrderSkipsCouponAndAllowsAtomicStaffDoneTap() throws Exception {
    String samosaId = findMenuId("samosa");
    String pohaId = findMenuId("poha");
    String kachoriId = findMenuId("kachori");
    String dosaId = findMenuId("masala dosa");
    String staffToken = loginStaff();

    // Seeded flags check
    mockMvc.perform(get("/api/menu"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items[?(@.name=='Samosa Plate (2 pcs)')].isInstant").value(org.hamcrest.Matchers.contains(true)))
        .andExpect(jsonPath("$.items[?(@.name=='Kanda Poha')].isInstant").value(org.hamcrest.Matchers.contains(true)))
        .andExpect(jsonPath("$.items[?(@.name=='Dal Kachori (2 pcs)')].isInstant").value(org.hamcrest.Matchers.contains(true)))
        .andExpect(jsonPath("$.items[?(@.name=='Masala Dosa')].isInstant").value(org.hamcrest.Matchers.contains(false)));

    // 1. Create all-instant order (Samosa + Poha + Kachori)
    MvcResult createRes = mockMvc.perform(post("/api/orders")
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "studentName", "Neha Quick",
                "items", List.of(
                    Map.of("menuItemId", samosaId, "quantity", 1),
                    Map.of("menuItemId", pohaId, "quantity", 1),
                    Map.of("menuItemId", kachoriId, "quantity", 1))))))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.order.requiresCoupon").value(false))
        .andReturn();

    JsonNode createJson = mapper.readTree(createRes.getResponse().getContentAsString());
    String orderId = createJson.get("order").get("id").asText();
    String gwOrderId = createJson.get("order").get("payment").get("gatewayOrderId").asText();
    String orderToken = createJson.get("orderAccessToken").asText();

    // Pay via mock-complete -> PAID, tokenNo=null, 0 coupons, 0 print_jobs
    mockMvc.perform(post("/api/payments/mock-complete")
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of("gatewayOrderId", gwOrderId))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.status").value("PAID"))
        .andExpect(jsonPath("$.order.requiresCoupon").value(false))
        .andExpect(jsonPath("$.order.tokenNo").value(org.hamcrest.Matchers.nullValue()))
        .andExpect(jsonPath("$.order.coupons.length()").value(0));

    Integer couponCount = db.jdbc().queryForObject(
        "SELECT COUNT(*) FROM coupons WHERE order_id = ?", Integer.class, orderId);
    Integer printJobCount = db.jdbc().queryForObject(
        "SELECT COUNT(*) FROM print_jobs WHERE order_id = ?", Integer.class, orderId);
    assertThat(couponCount).isZero();
    assertThat(printJobCount).isZero();

    // Must NOT appear on public TV display board
    mockMvc.perform(get("/api/display"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.nowPreparing.length()").value(0));

    // Appears in staff daily summary
    mockMvc.perform(get("/api/staff/summary").header("Authorization", "Bearer " + staffToken))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.summary.totalOrders").value(1));

    // Cannot reprint coupons for an instant order
    mockMvc.perform(post("/api/staff/orders/" + orderId + "/reprint")
            .header("Authorization", "Bearer " + staffToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.error").value("NO_COUPON_ORDER"));

    // Handover without auth/token rejected
    mockMvc.perform(post("/api/orders/" + orderId + "/handover"))
        .andExpect(status().isUnauthorized());

    // 5 concurrent DONE taps -> exactly 1 succeeds (200), 4 fail (409 ALREADY_HANDED_OVER)
    ExecutorService pool = Executors.newFixedThreadPool(5);
    CountDownLatch gate = new CountDownLatch(1);
    List<Future<Integer>> futures = new ArrayList<>();
    for (int i = 0; i < 5; i++) {
      futures.add(pool.submit(() -> {
        gate.await();
        return mockMvc.perform(post("/api/orders/" + orderId + "/handover")
                .header("X-Order-Token", orderToken))
            .andReturn()
            .getResponse()
            .getStatus();
      }));
    }
    gate.countDown();
    int ok = 0;
    int conflict = 0;
    for (Future<Integer> f : futures) {
      int sc = f.get();
      if (sc == 200) ok++;
      else if (sc == 409) conflict++;
    }
    pool.shutdown();
    assertThat(ok).isEqualTo(1);
    assertThat(conflict).isEqualTo(4);

    // 2. Mixed cart (Masala Dosa + Samosa) -> splits into instant copy (PENDING) + kitchen copy (token + 2 coupons + kitchen-only print payload)
    MvcResult mixedRes = mockMvc.perform(post("/api/orders")
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "studentName", "Mixed Student",
                "items", List.of(
                    Map.of("menuItemId", dosaId, "quantity", 1),
                    Map.of("menuItemId", samosaId, "quantity", 1))))))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.order.requiresCoupon").value(true))
        .andExpect(jsonPath("$.order.instantStatus").value("PENDING"))
        .andReturn();
    JsonNode mixedJson = mapper.readTree(mixedRes.getResponse().getContentAsString());
    String mixedOrderId = mixedJson.get("order").get("id").asText();
    String mixedGwId = mixedJson.get("order").get("payment").get("gatewayOrderId").asText();
    String mixedToken = mixedJson.get("orderAccessToken").asText();

    mockMvc.perform(post("/api/payments/mock-complete")
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of("gatewayOrderId", mixedGwId))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.requiresCoupon").value(true))
        .andExpect(jsonPath("$.order.instantStatus").value("PENDING"))
        .andExpect(jsonPath("$.order.tokenNo").value(1))
        .andExpect(jsonPath("$.order.coupons.length()").value(2));

    // Verify kitchen/collect print payloads contain ONLY Masala Dosa (NOT Samosa!)
    List<String> payloads = db.jdbc().queryForList(
        "SELECT payload_json FROM print_jobs WHERE order_id = ?", String.class, mixedOrderId);
    assertThat(payloads).hasSize(2);
    for (String pj : payloads) {
      assertThat(pj).contains("Masala Dosa").doesNotContain("Samosa");
    }

    // Staff taps DONE once for the instant Samosa copy -> instantStatus becomes DONE, kitchen stays PAID!
    mockMvc.perform(post("/api/orders/" + mixedOrderId + "/handover")
            .header("X-Order-Token", mixedToken))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.instantStatus").value("DONE"))
        .andExpect(jsonPath("$.order.status").value("PAID"))
        .andExpect(jsonPath("$.order.instantCollectedAt").isNotEmpty());

    // Tapping DONE a second time is permanently rejected (409 ALREADY_HANDED_OVER)
    mockMvc.perform(post("/api/orders/" + mixedOrderId + "/handover")
            .header("X-Order-Token", mixedToken))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.error").value("ALREADY_HANDED_OVER"));

    // Kitchen worker taps Preparing on the kitchen copy directly
    mockMvc.perform(patch("/api/staff/orders/" + mixedOrderId + "/status")
            .header("Authorization", "Bearer " + staffToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"status\":\"PREPARING\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.status").value("PREPARING"))
        .andExpect(jsonPath("$.order.instantStatus").value("DONE"));

    // Pure kitchen order (Masala Dosa only) -> instantStatus=NONE, /handover rejected (400 COUPON_REQUIRED)
    MvcResult kitchenOnlyRes = mockMvc.perform(post("/api/orders")
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "studentName", "Dosa Only",
                "items", List.of(Map.of("menuItemId", dosaId, "quantity", 1))))))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.order.instantStatus").value("NONE"))
        .andReturn();
    JsonNode kJson = mapper.readTree(kitchenOnlyRes.getResponse().getContentAsString());
    String kOrderId = kJson.get("order").get("id").asText();
    String kToken = kJson.get("orderAccessToken").asText();
    mockMvc.perform(post("/api/orders/" + kOrderId + "/handover")
            .header("X-Order-Token", kToken))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.error").value("COUPON_REQUIRED"));

    // 3. Staff cash order for instant item works without NPE on null tokenNo & allows direct COLLECTED
    MvcResult cashRes = mockMvc.perform(post("/api/staff/orders/cash")
            .header("Authorization", "Bearer " + staffToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content(mapper.writeValueAsString(Map.of(
                "studentName", "Cash Samosa",
                "items", List.of(Map.of("menuItemId", samosaId, "quantity", 2))))))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.order.status").value("PAID"))
        .andExpect(jsonPath("$.order.requiresCoupon").value(false))
        .andExpect(jsonPath("$.order.tokenNo").value(org.hamcrest.Matchers.nullValue()))
        .andExpect(jsonPath("$.order.coupons.length()").value(0))
        .andReturn();
    String cashOrderId = mapper.readTree(cashRes.getResponse().getContentAsString()).get("order").get("id").asText();

    mockMvc.perform(patch("/api/staff/orders/" + cashOrderId + "/status")
            .header("Authorization", "Bearer " + staffToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"status\":\"COLLECTED\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.status").value("COLLECTED"));
  }
}
