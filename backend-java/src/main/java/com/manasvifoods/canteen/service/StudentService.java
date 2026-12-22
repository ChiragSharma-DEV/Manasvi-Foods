package com.manasvifoods.canteen.service;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.common.JwtService;
import com.manasvifoods.canteen.common.JwtService.StudentTokenPayload;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.db.DbDialect;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;

@Service
public class StudentService {

  private static final SecureRandom RANDOM = new SecureRandom();
  private final DbClient db;
  private final AppProperties props;
  private final JwtService jwtService;
  private final OtpAdapter otpAdapter;

  public StudentService(
      DbClient db, AppProperties props, JwtService jwtService, OtpAdapter otpAdapter) {
    this.db = db;
    this.props = props;
    this.jwtService = jwtService;
    this.otpAdapter = otpAdapter;
  }

  public static String normalizePhone(String raw) {
    if (raw == null) return "";
    String digits = raw.replaceAll("[^0-9+]", "").trim();
    if (digits.length() < 10) return digits;
    return digits.substring(digits.length() - 10);
  }

  public Map<String, Object> requestOtp(String rawPhone, String tenantId, String canteenName) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    String phone = normalizePhone(rawPhone);
    if (!phone.matches("^\\d{10}$")) {
      throw new AppException(400, "INVALID_PHONE", "Enter a valid 10-digit mobile number");
    }

    String code = String.valueOf(100000 + RANDOM.nextInt(900000));
    String otpHash = CryptoUtils.sha256Hex(tid + ":" + phone + ":" + code);

    db.withTenantTransaction(tid, jdbc -> {
      String lockSuffix = db.getDialect() == DbDialect.POSTGRES ? " FOR UPDATE" : "";
      List<Map<String, Object>> recent = jdbc.queryForList(
          "SELECT created_at FROM student_otps WHERE tenant_id = ? AND phone = ? AND consumed_at IS NULL "
              + "ORDER BY created_at DESC LIMIT 1" + lockSuffix,
          tid, phone);
      if (!recent.isEmpty()) {
        Instant created = TenantService.parseDbTimestamp(recent.get(0).get("created_at"));
        if (created != null) {
          long ageMs = Instant.now().toEpochMilli() - created.toEpochMilli();
          if (ageMs >= 0 && ageMs < 30_000L) {
            throw new AppException(
                429, "OTP_COOLDOWN", "Please wait 30 seconds before requesting another OTP.");
          }
        }
      }

      if (db.getDialect() == DbDialect.POSTGRES) {
        jdbc.update(
            "INSERT INTO student_otps (id, tenant_id, phone, otp_hash, expires_at, attempts, created_at) "
                + "VALUES (?, ?, ?, ?, NOW() + INTERVAL '5 minutes', 0, NOW())",
            UUID.randomUUID().toString(), tid, phone, otpHash);
      } else {
        Instant now = Instant.now();
        Instant expires = now.plus(5, ChronoUnit.MINUTES);
        jdbc.update(
            "INSERT INTO student_otps (id, tenant_id, phone, otp_hash, expires_at, attempts, created_at) "
                + "VALUES (?, ?, ?, ?, ?, 0, ?)",
            UUID.randomUUID().toString(), tid, phone, otpHash, expires.toString(), now.toString());
      }
      return null;
    });

    otpAdapter.sendOtp(phone, code, canteenName != null ? canteenName : props.getCanteenName());

    Map<String, Object> out = new LinkedHashMap<>();
    out.put("status", "sent");
    if (!props.isProduction()) {
      out.put("devOtp", code);
    }
    return out;
  }

  public Map<String, Object> verifyOtp(String rawPhone, String otp, String name, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    String phone = normalizePhone(rawPhone);
    String now = Instant.now().toString();

    Map<String, Object> txResult = db.withTenantTransaction(tid, jdbc -> {
      String expiredExpr = db.getDialect() == DbDialect.POSTGRES ? "(expires_at <= NOW())" : "0";
      String lockSuffix = db.getDialect() == DbDialect.POSTGRES ? " FOR UPDATE" : "";
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT id, otp_hash, expires_at, attempts, consumed_at, " + expiredExpr + " AS is_expired "
              + "FROM student_otps WHERE tenant_id = ? AND phone = ? ORDER BY created_at DESC LIMIT 1"
              + lockSuffix,
          tid, phone);
      if (rows.isEmpty()) {
        throw new AppException(400, "OTP_NOT_FOUND", "Please request an OTP first");
      }

      Map<String, Object> rec = rows.get(0);
      if (rec.get("consumed_at") != null) {
        throw new AppException(400, "OTP_USED", "This OTP has already been used. Request a new one.");
      }

      boolean expired;
      if (db.getDialect() == DbDialect.POSTGRES) {
        Object v = rec.get("is_expired");
        expired = v instanceof Boolean b ? b : (v instanceof Number n && n.intValue() != 0);
      } else {
        Instant expAt = TenantService.parseDbTimestamp(rec.get("expires_at"));
        expired = expAt != null && !expAt.isAfter(Instant.now());
      }
      if (expired) {
        throw new AppException(400, "OTP_EXPIRED", "OTP has expired. Please request a new one.");
      }

      int attempts = ((Number) rec.get("attempts")).intValue();
      if (attempts >= 5) {
        throw new AppException(429, "OTP_MAX_ATTEMPTS", "Too many wrong OTP attempts. Request a new OTP.");
      }

      String recordId = (String) rec.get("id");
      String expectedHash = CryptoUtils.sha256Hex(tid + ":" + phone + ":" + otp.trim());
      if (!CryptoUtils.timingSafeEqual(expectedHash, (String) rec.get("otp_hash"))) {
        jdbc.update("UPDATE student_otps SET attempts = attempts + 1 WHERE id = ?", recordId);
        // Return sentinel so attempts increment commits instead of rolling back
        return Map.of("invalidOtp", true);
      }

      int updated = jdbc.update(
          "UPDATE student_otps SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL",
          now, recordId);
      if (updated == 0) {
        throw new AppException(400, "OTP_USED", "This OTP has already been used. Request a new one.");
      }

      List<Map<String, Object>> existing = jdbc.queryForList(
          "SELECT id, phone, name FROM students WHERE tenant_id = ? AND phone = ?", tid, phone);
      String studentId;
      String finalName;
      if (existing.isEmpty()) {
        studentId = UUID.randomUUID().toString();
        finalName = (name != null && !name.trim().isEmpty()) ? name.trim() : "Student";
        jdbc.update(
            "INSERT INTO students (id, tenant_id, phone, name, last_login_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            studentId, tid, phone, finalName, now, now);
      } else {
        Map<String, Object> st = existing.get(0);
        studentId = (String) st.get("id");
        finalName = (name != null && !name.trim().isEmpty()) ? name.trim() : (String) st.get("name");
        jdbc.update("UPDATE students SET name = ?, last_login_at = ? WHERE id = ?", finalName, now, studentId);
      }

      String token = jwtService.signStudentToken(new StudentTokenPayload(studentId, tid, phone, finalName));
      Map<String, Object> studentDto = Map.of(
          "id", studentId,
          "tenantId", tid,
          "phone", phone,
          "name", finalName);
      return Map.of("invalidOtp", false, "student", studentDto, "token", token);
    });

    if (Boolean.TRUE.equals(txResult.get("invalidOtp"))) {
      throw new AppException(401, "INVALID_OTP", "Incorrect OTP");
    }

    return Map.of("student", txResult.get("student"), "token", txResult.get("token"));
  }
}
