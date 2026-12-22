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
import jakarta.servlet.http.Cookie;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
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
class AuthAndSecurityIntegrationTest {

  @TempDir static Path tempDir;

  @DynamicPropertySource
  static void props(DynamicPropertyRegistry reg) {
    reg.add("manasvi.db-client", () -> "sqlite");
    reg.add("manasvi.sqlite-path", () -> tempDir.resolve("m2-test.db").toString());
    reg.add("manasvi.auth-rate-limit-max", () -> "200");
    reg.add("manasvi.rate-limit-max", () -> "1000");
  }

  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper mapper;
  @Autowired AppProperties appProperties;
  @Autowired DbClient db;

  @Test
  void corsLoginCsrfRefreshLockoutAndTenantIsolation() throws Exception {
    // 1. CORS rejection for unauthorized origin
    mockMvc.perform(get("/api/health").header("Origin", "https://evil-attacker.example"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.error").value("CORS_FORBIDDEN"));

    // 2. Login as OWNER -> cookies + CSRF
    MvcResult loginRes = mockMvc.perform(post("/api/auth/login")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"admin\",\"password\":\"" + appProperties.getAdminDefaultPassword() + "\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.token").isNotEmpty())
        .andExpect(jsonPath("$.csrfToken").isNotEmpty())
        .andReturn();

    Cookie[] cookies = loginRes.getResponse().getCookies();
    JsonNode loginJson = mapper.readTree(loginRes.getResponse().getContentAsString());
    String csrf = loginJson.get("csrfToken").asText();
    Cookie refreshCookie = findCookie(cookies, "mf_refresh_token");
    assertThat(refreshCookie).isNotNull();

    // Cookie mutating request WITHOUT CSRF rejected
    mockMvc.perform(patch("/api/tenant/settings")
            .cookie(cookies)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"gstRateBps\":500}"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.error").value("CSRF_INVALID"));

    // Reject javascript: logoUrl even with CSRF
    mockMvc.perform(patch("/api/tenant/settings")
            .cookie(cookies)
            .header("X-CSRF-Token", csrf)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"logoUrl\":\"javascript:alert(1)\"}"))
        .andExpect(status().isBadRequest());

    // Valid CSRF saves encrypted Razorpay keys and masks keyId
    mockMvc.perform(patch("/api/tenant/settings")
            .cookie(cookies)
            .header("X-CSRF-Token", csrf)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"paymentKeys\":{\"keyId\":\"rzp_test_123456\",\"keySecret\":\"sec_123\",\"webhookSecret\":\"wh_123\"}}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.tenant.hasPaymentKeys").value(true))
        .andExpect(jsonPath("$.tenant.paymentKeyIdMasked").value("rzp_test****"));

    // 3. Concurrent refresh rotation succeeds at most ONCE
    int threads = 5;
    ExecutorService pool = Executors.newFixedThreadPool(threads);
    CountDownLatch gate = new CountDownLatch(1);
    List<Callable<Integer>> tasks = new ArrayList<>();
    for (int i = 0; i < threads; i++) {
      tasks.add(() -> {
        gate.await();
        return mockMvc.perform(post("/api/auth/refresh")
                .cookie(cookies)
                .header("X-CSRF-Token", csrf)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"))
            .andReturn().getResponse().getStatus();
      });
    }
    List<Future<Integer>> futures = new ArrayList<>();
    for (Callable<Integer> t : tasks) futures.add(pool.submit(t));
    gate.countDown();
    List<Integer> statuses = new ArrayList<>();
    for (Future<Integer> f : futures) statuses.add(f.get());
    pool.shutdown();

    assertThat(statuses.stream().filter(s -> s == 200).count()).isEqualTo(1);
    assertThat(statuses.stream().filter(s -> s == 401).count()).isEqualTo(4);

    // 4. Multi-tenant creation & cross-tenant rejection
    MvcResult superLogin = mockMvc.perform(post("/api/auth/login")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"superadmin\",\"password\":\"" + appProperties.getSuperAdminDefaultPassword() + "\"}"))
        .andExpect(status().isOk()).andReturn();
    String superToken = mapper.readTree(superLogin.getResponse().getContentAsString()).get("token").asText();

    mockMvc.perform(post("/api/platform/tenants")
            .header("Authorization", "Bearer " + superToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"slug\":\"south-canteen\",\"name\":\"South Canteen\",\"ownerUsername\":\"s_owner\",\"ownerPassword\":\"SouthOwner!23\"}"))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.tenant.slug").value("south-canteen"))
        .andExpect(jsonPath("$.printAgentKey").isNotEmpty());

    MvcResult sLogin = mockMvc.perform(post("/api/auth/login")
            .header("X-Tenant-Slug", "south-canteen")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"s_owner\",\"password\":\"SouthOwner!23\"}"))
        .andExpect(status().isOk()).andReturn();
    String sToken = mapper.readTree(sLogin.getResponse().getContentAsString()).get("token").asText();

    mockMvc.perform(get("/api/tenant/settings")
            .header("Authorization", "Bearer " + sToken)
            .header("X-Tenant-Slug", "manasvi-foods"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.error").value("TENANT_MISMATCH"));

    // 5. Account lockout after 5 failed attempts
    for (int i = 0; i < 4; i++) {
      mockMvc.perform(post("/api/auth/login")
              .contentType(MediaType.APPLICATION_JSON)
              .content("{\"username\":\"staff\",\"password\":\"wrong\"}"))
          .andExpect(status().isUnauthorized());
    }
    mockMvc.perform(post("/api/auth/login")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"staff\",\"password\":\"wrong\"}"))
        .andExpect(status().isLocked())
        .andExpect(jsonPath("$.error").value("ACCOUNT_LOCKED"));
    mockMvc.perform(post("/api/auth/login")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"staff\",\"password\":\"" + appProperties.getStaffDefaultPassword() + "\"}"))
        .andExpect(status().isLocked());
  }

  @Test
  void studentOtpCooldownBurstAndPersistentFiveAttemptLockout() throws Exception {
    // Concurrent burst on same phone -> only 1 succeeds, 4 get OTP_COOLDOWN
    int threads = 5;
    ExecutorService pool = Executors.newFixedThreadPool(threads);
    CountDownLatch gate = new CountDownLatch(1);
    List<Future<MvcResult>> futures = new ArrayList<>();
    for (int i = 0; i < threads; i++) {
      futures.add(pool.submit(() -> {
        gate.await();
        return mockMvc.perform(post("/api/student/otp/request")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"phone\":\"9555555555\"}"))
            .andReturn();
      }));
    }
    gate.countDown();
    int okCount = 0;
    int cooldownCount = 0;
    String validOtp = null;
    for (Future<MvcResult> f : futures) {
      MvcResult r = f.get();
      if (r.getResponse().getStatus() == 200) {
        okCount++;
        validOtp = mapper.readTree(r.getResponse().getContentAsString()).get("devOtp").asText();
      } else if (r.getResponse().getStatus() == 429) {
        cooldownCount++;
      }
    }
    pool.shutdown();
    assertThat(okCount).isEqualTo(1);
    assertThat(cooldownCount).isEqualTo(4);
    assertThat(validOtp).matches("^\\d{6}$");

    // 5 wrong OTPs must persist and lock 6th attempt even with valid OTP
    for (int i = 0; i < 5; i++) {
      mockMvc.perform(post("/api/student/otp/verify")
              .contentType(MediaType.APPLICATION_JSON)
              .content("{\"phone\":\"9555555555\",\"otp\":\"000000\"}"))
          .andExpect(status().isUnauthorized());
    }
    mockMvc.perform(post("/api/student/otp/verify")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"phone\":\"9555555555\",\"otp\":\"" + validOtp + "\"}"))
        .andExpect(status().isTooManyRequests())
        .andExpect(jsonPath("$.error").value("OTP_MAX_ATTEMPTS"));

    // Valid OTP on fresh phone signs in student and sets student cookie
    MvcResult freshOtp = mockMvc.perform(post("/api/student/otp/request")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"phone\":\"9876543210\"}"))
        .andExpect(status().isOk()).andReturn();
    String code = mapper.readTree(freshOtp.getResponse().getContentAsString()).get("devOtp").asText();

    MvcResult verRes = mockMvc.perform(post("/api/student/otp/verify")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"phone\":\"9876543210\",\"otp\":\"" + code + "\",\"name\":\"Ananya\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.student.name").value("Ananya"))
        .andReturn();
    String studentToken = mapper.readTree(verRes.getResponse().getContentAsString()).get("token").asText();

    mockMvc.perform(get("/api/student/me").header("Authorization", "Bearer " + studentToken))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.student.phone").value("9876543210"));
  }

  private Cookie findCookie(Cookie[] cookies, String name) {
    if (cookies == null) return null;
    for (Cookie c : cookies) {
      if (name.equals(c.getName())) return c;
    }
    return null;
  }
}
