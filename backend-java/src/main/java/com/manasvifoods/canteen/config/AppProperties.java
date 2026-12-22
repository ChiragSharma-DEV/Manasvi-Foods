package com.manasvifoods.canteen.config;

import jakarta.annotation.PostConstruct;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "manasvi")
public class AppProperties {

  public static final String DEFAULT_JWT_SECRET = "dev-change-this-super-secret-jwt-key-32chars";
  public static final String DEFAULT_QR_HMAC_SECRET = "dev-change-this-qr-hmac-secret-key";
  public static final String DEFAULT_STAFF_PASSWORD = "canteen-staff-123";
  public static final String DEFAULT_ADMIN_PASSWORD = "canteen-admin-123";
  public static final String DEFAULT_PRINT_AGENT_KEY = "mf_pa_dev_key_1";

  private String nodeEnv = "development";
  private String corsOrigin = "http://localhost:5173,http://127.0.0.1:5173";
  private String canteenTimezone = "Asia/Kolkata";
  private String canteenName = "Manasvi Foods";
  private String jwtSecret = DEFAULT_JWT_SECRET;
  private String tenantEncryptionKey = "";
  private int jwtAccessExpiresMinutes = 15;
  private int refreshTokenTtlDays = 7;
  private int loginMaxFailures = 5;
  private int loginLockoutMinutes = 15;
  private long rateLimitWindowMs = 60000L;
  private int rateLimitMax = 300;
  private int authRateLimitMax = 20;
  private String qrHmacSecret = DEFAULT_QR_HMAC_SECRET;
  private String staffDefaultPassword = DEFAULT_STAFF_PASSWORD;
  private String adminDefaultPassword = DEFAULT_ADMIN_PASSWORD;
  private String superAdminDefaultPassword = DEFAULT_ADMIN_PASSWORD;
  private String printAgentDefaultKey = DEFAULT_PRINT_AGENT_KEY;
  private String dbClient = "auto";
  private String databaseUrl = "postgresql://canteen:canteen_secret@localhost:5432/canteen_db";
  private String sqlitePath = "../data/canteen.db";
  private String paymentProvider = "mock";
  private String otpProvider = "mock";
  private String notificationProvider = "mock";
  private String razorpayKeyId = "";
  private String razorpayKeySecret = "";
  private String razorpayWebhookSecret = "";

  @PostConstruct
  public void validateProductionConfig() {
    if (!"production".equalsIgnoreCase(nodeEnv)) {
      return;
    }
    List<String> errors = new ArrayList<>();
    if ("mock".equalsIgnoreCase(paymentProvider)) {
      errors.add("PAYMENT_PROVIDER=mock is forbidden in production.");
    }
    if ("mock".equalsIgnoreCase(otpProvider)) {
      errors.add("OTP_PROVIDER=mock is forbidden in production.");
    }
    if ("mock".equalsIgnoreCase(notificationProvider)) {
      errors.add("NOTIFICATION_PROVIDER=mock is forbidden in production.");
    }
    if ("sqlite".equalsIgnoreCase(dbClient)) {
      errors.add("DB_CLIENT=sqlite is forbidden in production.");
    }
    if (DEFAULT_JWT_SECRET.equals(jwtSecret) || jwtSecret.length() < 16) {
      errors.add("JWT_SECRET must be changed (min 16 chars) in production.");
    }
    if (DEFAULT_QR_HMAC_SECRET.equals(qrHmacSecret) || qrHmacSecret.length() < 16) {
      errors.add("QR_HMAC_SECRET must be changed (min 16 chars) in production.");
    }
    if (DEFAULT_STAFF_PASSWORD.equals(staffDefaultPassword)) {
      errors.add("STAFF_DEFAULT_PASSWORD must be changed in production.");
    }
    if (DEFAULT_ADMIN_PASSWORD.equals(adminDefaultPassword)) {
      errors.add("ADMIN_DEFAULT_PASSWORD must be changed in production.");
    }
    if (DEFAULT_ADMIN_PASSWORD.equals(superAdminDefaultPassword)) {
      errors.add("SUPER_ADMIN_DEFAULT_PASSWORD must be changed in production.");
    }
    if (DEFAULT_PRINT_AGENT_KEY.equals(printAgentDefaultKey) || printAgentDefaultKey.length() < 16) {
      errors.add("PRINT_AGENT_DEFAULT_KEY must be changed (min 16 chars) in production.");
    }
    if (tenantEncryptionKey == null || tenantEncryptionKey.length() < 16) {
      errors.add("TENANT_ENCRYPTION_KEY must be configured (min 16 chars) in production.");
    }
    if ("razorpay".equalsIgnoreCase(paymentProvider)
        && (razorpayKeyId.isBlank() || razorpayKeySecret.isBlank() || razorpayWebhookSecret.isBlank())) {
      errors.add("RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET are required.");
    }
    List<String> origins = getAllowedOrigins();
    if (origins.isEmpty() || origins.contains("*")) {
      errors.add("CORS_ORIGIN must list explicit allowed origins (no wildcard *) in production.");
    }
    if (!errors.isEmpty()) {
      throw new IllegalStateException("Unsafe production configuration:\n- " + String.join("\n- ", errors));
    }
  }

  public Path resolveSqlitePath() {
    Path raw = Paths.get(sqlitePath);
    if (raw.isAbsolute()) {
      return raw.normalize();
    }
    Path cwd = Paths.get("").toAbsolutePath().normalize();
    Path candidate = cwd.resolve(raw).normalize();
    if (Files.exists(candidate) || Files.exists(cwd.resolve("pom.xml"))) {
      return candidate;
    }
    return cwd.resolve("data/canteen.db").normalize();
  }

  public List<String> getAllowedOrigins() {
    return Arrays.stream(corsOrigin.split(","))
        .map(String::trim)
        .filter(s -> !s.isEmpty())
        .toList();
  }

  public boolean isProduction() {
    return "production".equalsIgnoreCase(nodeEnv);
  }

  public String getNodeEnv() { return nodeEnv; }
  public void setNodeEnv(String nodeEnv) { this.nodeEnv = nodeEnv; }
  public String getCorsOrigin() { return corsOrigin; }
  public void setCorsOrigin(String corsOrigin) { this.corsOrigin = corsOrigin; }
  public String getCanteenTimezone() { return canteenTimezone; }
  public void setCanteenTimezone(String canteenTimezone) { this.canteenTimezone = canteenTimezone; }
  public String getCanteenName() { return canteenName; }
  public void setCanteenName(String canteenName) { this.canteenName = canteenName; }
  public String getJwtSecret() { return jwtSecret; }
  public void setJwtSecret(String jwtSecret) { this.jwtSecret = jwtSecret; }
  public String getTenantEncryptionKey() { return tenantEncryptionKey; }
  public void setTenantEncryptionKey(String tenantEncryptionKey) { this.tenantEncryptionKey = tenantEncryptionKey; }
  public int getJwtAccessExpiresMinutes() { return jwtAccessExpiresMinutes; }
  public void setJwtAccessExpiresMinutes(int jwtAccessExpiresMinutes) { this.jwtAccessExpiresMinutes = jwtAccessExpiresMinutes; }
  public int getRefreshTokenTtlDays() { return refreshTokenTtlDays; }
  public void setRefreshTokenTtlDays(int refreshTokenTtlDays) { this.refreshTokenTtlDays = refreshTokenTtlDays; }
  public int getLoginMaxFailures() { return loginMaxFailures; }
  public void setLoginMaxFailures(int loginMaxFailures) { this.loginMaxFailures = loginMaxFailures; }
  public int getLoginLockoutMinutes() { return loginLockoutMinutes; }
  public void setLoginLockoutMinutes(int loginLockoutMinutes) { this.loginLockoutMinutes = loginLockoutMinutes; }
  public long getRateLimitWindowMs() { return rateLimitWindowMs; }
  public void setRateLimitWindowMs(long rateLimitWindowMs) { this.rateLimitWindowMs = rateLimitWindowMs; }
  public int getRateLimitMax() { return rateLimitMax; }
  public void setRateLimitMax(int rateLimitMax) { this.rateLimitMax = rateLimitMax; }
  public int getAuthRateLimitMax() { return authRateLimitMax; }
  public void setAuthRateLimitMax(int authRateLimitMax) { this.authRateLimitMax = authRateLimitMax; }
  public String getQrHmacSecret() { return qrHmacSecret; }
  public void setQrHmacSecret(String qrHmacSecret) { this.qrHmacSecret = qrHmacSecret; }
  public String getStaffDefaultPassword() { return staffDefaultPassword; }
  public void setStaffDefaultPassword(String staffDefaultPassword) { this.staffDefaultPassword = staffDefaultPassword; }
  public String getAdminDefaultPassword() { return adminDefaultPassword; }
  public void setAdminDefaultPassword(String adminDefaultPassword) { this.adminDefaultPassword = adminDefaultPassword; }
  public String getSuperAdminDefaultPassword() { return superAdminDefaultPassword; }
  public void setSuperAdminDefaultPassword(String superAdminDefaultPassword) { this.superAdminDefaultPassword = superAdminDefaultPassword; }
  public String getPrintAgentDefaultKey() { return printAgentDefaultKey; }
  public void setPrintAgentDefaultKey(String printAgentDefaultKey) { this.printAgentDefaultKey = printAgentDefaultKey; }
  public String getDbClient() { return dbClient; }
  public void setDbClient(String dbClient) { this.dbClient = dbClient; }
  public String getDatabaseUrl() { return databaseUrl; }
  public void setDatabaseUrl(String databaseUrl) { this.databaseUrl = databaseUrl; }
  public String getSqlitePath() { return sqlitePath; }
  public void setSqlitePath(String sqlitePath) { this.sqlitePath = sqlitePath; }
  public String getPaymentProvider() { return paymentProvider; }
  public void setPaymentProvider(String paymentProvider) { this.paymentProvider = paymentProvider; }
  public String getOtpProvider() { return otpProvider; }
  public void setOtpProvider(String otpProvider) { this.otpProvider = otpProvider; }
  public String getNotificationProvider() { return notificationProvider; }
  public void setNotificationProvider(String notificationProvider) { this.notificationProvider = notificationProvider; }
  public String getRazorpayKeyId() { return razorpayKeyId; }
  public void setRazorpayKeyId(String razorpayKeyId) { this.razorpayKeyId = razorpayKeyId; }
  public String getRazorpayKeySecret() { return razorpayKeySecret; }
  public void setRazorpayKeySecret(String razorpayKeySecret) { this.razorpayKeySecret = razorpayKeySecret; }
  public String getRazorpayWebhookSecret() { return razorpayWebhookSecret; }
  public void setRazorpayWebhookSecret(String razorpayWebhookSecret) { this.razorpayWebhookSecret = razorpayWebhookSecret; }
}
