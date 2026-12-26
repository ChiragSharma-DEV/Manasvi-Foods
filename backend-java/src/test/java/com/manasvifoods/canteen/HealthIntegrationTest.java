package com.manasvifoods.canteen;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DbClient;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class HealthIntegrationTest {

  @TempDir static Path tempDir;

  @DynamicPropertySource
  static void dbProps(DynamicPropertyRegistry reg) {
    reg.add("manasvi.db-client", () -> "sqlite");
    reg.add("manasvi.sqlite-path", () -> tempDir.resolve("m1-test.db").toString());
  }

  @Autowired MockMvc mockMvc;
  @Autowired DbClient db;

  @Test
  void healthAndSeedVerification() throws Exception {
    mockMvc.perform(get("/healthz"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("alive"));

    mockMvc.perform(get("/readyz"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("ready"))
        .andExpect(jsonPath("$.dbDialect").value("sqlite"));

    mockMvc.perform(get("/api/health"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("ok"))
        .andExpect(jsonPath("$.allowMockPayment").value(true))
        .andExpect(jsonPath("$.tenant.slug").value("manasvi-foods"));

    Integer menuCount = db.jdbc().queryForObject("SELECT COUNT(*) FROM menu_items", Integer.class);
    Integer userCount = db.jdbc().queryForObject("SELECT COUNT(*) FROM users", Integer.class);
    assertThat(menuCount).isEqualTo(12);
    assertThat(userCount).isEqualTo(4);
  }

  @Test
  void refusesUnsafeProductionConfig() {
    AppProperties prod = new AppProperties();
    prod.setNodeEnv("production");
    assertThatThrownBy(prod::validateProductionConfig)
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("PAYMENT_PROVIDER=mock")
        .hasMessageContaining("JWT_SECRET");
  }
}
