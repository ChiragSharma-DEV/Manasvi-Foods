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
import com.manasvifoods.canteen.service.OrderService;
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
class MenuAndOrderIntegrationTest {

  @TempDir static Path tempDir;

  @DynamicPropertySource
  static void props(DynamicPropertyRegistry reg) {
    reg.add("manasvi.db-client", () -> "sqlite");
    reg.add("manasvi.sqlite-path", () -> tempDir.resolve("m3-test.db").toString());
    reg.add("manasvi.rate-limit-max", () -> "2000");
    reg.add("manasvi.auth-rate-limit-max", () -> "200");
  }

  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper mapper;
  @Autowired AppProperties appProperties;
  @Autowired OrderService orderService;

  private String loginAs(String username, String password) throws Exception {
    MvcResult res = mockMvc.perform(post("/api/auth/login")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"" + username + "\",\"password\":\"" + password + "\"}"))
        .andExpect(status().isOk())
        .andReturn();
    return mapper.readTree(res.getResponse().getContentAsString()).get("token").asText();
  }

  @Test
  void menuCrudPricingSlotRaceAndStockRace() throws Exception {
    String adminToken = loginAs("admin", appProperties.getAdminDefaultPassword());
    String staffToken = loginAs("staff", appProperties.getStaffDefaultPassword());

    // STAFF cannot create menu items
    mockMvc.perform(post("/api/menu")
            .header("Authorization", "Bearer " + staffToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"name\":\"Blocked\",\"category\":\"Snacks\",\"pricePaise\":2000}"))
        .andExpect(status().isForbidden());

    // Reject javascript: imageUrl
    mockMvc.perform(post("/api/menu")
            .header("Authorization", "Bearer " + adminToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"name\":\"Bad Img\",\"category\":\"Snacks\",\"pricePaise\":2000,\"imageUrl\":\"javascript:alert(1)\"}"))
        .andExpect(status().isBadRequest());

    // Create limited stock dish (₹100 = 10000 paise, stock = 3)
    MvcResult createdRes = mockMvc.perform(post("/api/menu")
            .header("Authorization", "Bearer " + adminToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"name\":\"Special Thali\",\"category\":\"Meals\",\"pricePaise\":10000,\"dailyStockLimit\":3,\"lowStockThreshold\":1}"))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.item.remainingStock").value(3))
        .andReturn();
    String limitedId = mapper.readTree(createdRes.getResponse().getContentAsString()).get("item").get("id").asText();

    // Concurrent stock race: 10 parallel orders for limited item (stock = 3)
    ExecutorService stockPool = Executors.newFixedThreadPool(10);
    CountDownLatch stockGate = new CountDownLatch(1);
    List<Future<Integer>> stockFutures = new ArrayList<>();
    for (int i = 0; i < 10; i++) {
      int idx = i;
      stockFutures.add(stockPool.submit(() -> {
        stockGate.await();
        return mockMvc.perform(post("/api/orders")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"studentName\":\"Racer " + idx + "\",\"items\":[{\"menuItemId\":\"" + limitedId + "\",\"quantity\":1}]}"))
            .andReturn().getResponse().getStatus();
      }));
    }
    stockGate.countDown();
    int stockOk = 0;
    int stockConflict = 0;
    for (Future<Integer> f : stockFutures) {
      int s = f.get();
      if (s == 201) stockOk++;
      else if (s == 409) stockConflict++;
    }
    stockPool.shutdown();
    assertThat(stockOk).isEqualTo(3);
    assertThat(stockConflict).isEqualTo(7);

    // Item is now auto-marked sold out; resetDailyStock restores it to 3
    MvcResult menuAfter = mockMvc.perform(get("/api/menu")).andExpect(status().isOk()).andReturn();
    JsonNode items = mapper.readTree(menuAfter.getResponse().getContentAsString()).get("items");
    JsonNode limitedNode = null;
    for (JsonNode n : items) {
      if (limitedId.equals(n.get("id").asText())) limitedNode = n;
    }
    assertThat(limitedNode).isNotNull();
    assertThat(limitedNode.get("isAvailable").asBoolean()).isFalse();
    assertThat(limitedNode.get("remainingStock").asInt()).isEqualTo(0);

    mockMvc.perform(post("/api/menu/reset-stock").header("Authorization", "Bearer " + adminToken))
        .andExpect(status().isOk());

    // Concurrent pickup slot race: slot with maxOrders = 2, 10 concurrent orders
    Map<String, Object> slot = orderService.createPickupSlot(
        null, "Rush Slot", "11:00", "11:15", 2, "tenant_manasvi");
    String slotId = String.valueOf(slot.get("id"));
    String unlimitedId = null;
    for (JsonNode n : items) {
      if ("Masala Dosa".equals(n.get("name").asText())) {
        unlimitedId = n.get("id").asText();
        break;
      }
    }
    assertThat(unlimitedId).isNotNull();

    ExecutorService slotPool = Executors.newFixedThreadPool(10);
    CountDownLatch slotGate = new CountDownLatch(1);
    List<Future<MvcResult>> slotFutures = new ArrayList<>();
    for (int i = 0; i < 10; i++) {
      int idx = i;
      String dishId = unlimitedId;
      slotFutures.add(slotPool.submit(() -> {
        slotGate.await();
        return mockMvc.perform(post("/api/orders")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"studentName\":\"Slot " + idx + "\",\"pickupSlotId\":\"" + slotId
                    + "\",\"items\":[{\"menuItemId\":\"" + dishId + "\",\"quantity\":2}]}"))
            .andReturn();
      }));
    }
    slotGate.countDown();
    int slotOk = 0;
    int slotFull = 0;
    for (Future<MvcResult> f : slotFutures) {
      MvcResult r = f.get();
      if (r.getResponse().getStatus() == 201) {
        slotOk++;
        // Server calculated price for 2x Masala Dosa (2 * 5500 = 11000)
        assertThat(mapper.readTree(r.getResponse().getContentAsString())
            .get("order").get("totalPaise").asInt()).isEqualTo(11000);
      } else if (r.getResponse().getStatus() == 409) {
        assertThat(mapper.readTree(r.getResponse().getContentAsString()).get("error").asText())
            .isEqualTo("SLOT_FULL");
        slotFull++;
      }
    }
    slotPool.shutdown();
    assertThat(slotOk).isEqualTo(2);
    assertThat(slotFull).isEqualTo(8);

    // Order ownership & guest phone isolation
    MvcResult guestRes = mockMvc.perform(post("/api/orders")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"studentName\":\"Guest\",\"studentPhone\":\"9777777777\",\"items\":[{\"menuItemId\":\"" + unlimitedId + "\",\"quantity\":1}]}"))
        .andExpect(status().isCreated()).andReturn();
    JsonNode guestJson = mapper.readTree(guestRes.getResponse().getContentAsString());
    String guestOrderId = guestJson.get("order").get("id").asText();
    String guestToken = guestJson.get("orderAccessToken").asText();

    mockMvc.perform(get("/api/orders/" + guestOrderId)).andExpect(status().isUnauthorized());
    mockMvc.perform(get("/api/orders/" + guestOrderId).header("X-Order-Token", guestToken))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.order.totalPaise").value(5500));

    // Student logging in with 9777777777 must NOT inherit unverified guest order
    MvcResult otpReq = mockMvc.perform(post("/api/student/otp/request")
            .contentType(MediaType.APPLICATION_JSON).content("{\"phone\":\"9777777777\"}"))
        .andExpect(status().isOk()).andReturn();
    String code = mapper.readTree(otpReq.getResponse().getContentAsString()).get("devOtp").asText();
    MvcResult otpVer = mockMvc.perform(post("/api/student/otp/verify")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"phone\":\"9777777777\",\"otp\":\"" + code + "\"}"))
        .andExpect(status().isOk()).andReturn();
    String stToken = mapper.readTree(otpVer.getResponse().getContentAsString()).get("token").asText();

    mockMvc.perform(get("/api/student/orders").header("Authorization", "Bearer " + stToken))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.orders.length()").value(0));

    // Update menu item price
    mockMvc.perform(patch("/api/menu/" + limitedId)
            .header("Authorization", "Bearer " + adminToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"pricePaise\":12000}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.item.pricePaise").value(12000));

    // Display & slots endpoints respond 200
    mockMvc.perform(get("/api/display")).andExpect(status().isOk());
    mockMvc.perform(get("/api/slots")).andExpect(status().isOk());
    mockMvc.perform(get("/api/orders/estimate")).andExpect(status().isOk());
  }
}
