package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.common.JwtService;
import com.manasvifoods.canteen.common.JwtService.StaffAuthPayload;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.db.DbDialect;
import com.manasvifoods.canteen.security.AuthGuard;
import com.manasvifoods.canteen.service.AuditService;
import com.manasvifoods.canteen.service.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

  private static final String DUMMY_PASSWORD_HASH =
      CryptoUtils.hashPassword("dummy-timing-equalizer-secret");

  public record LoginRequest(
      @NotBlank @Size(max = 64) String username,
      @NotBlank @Size(max = 128) String password) {}

  public record RefreshRequest(@Size(min = 16, max = 256) String refreshToken) {}

  private final DbClient db;
  private final AppProperties props;
  private final JwtService jwtService;
  private final AuthGuard authGuard;
  private final AuditService auditService;

  public AuthController(
      DbClient db,
      AppProperties props,
      JwtService jwtService,
      AuthGuard authGuard,
      AuditService auditService) {
    this.db = db;
    this.props = props;
    this.jwtService = jwtService;
    this.authGuard = authGuard;
    this.auditService = auditService;
  }

  @PostMapping("/login")
  public Map<String, Object> login(
      @Valid @RequestBody LoginRequest body,
      HttpServletRequest req,
      HttpServletResponse res) {
    String tenantId = AuthGuard.tenantId(req);
    String username = body.username().trim();
    String lockCols = db.getDialect() == DbDialect.POSTGRES
        ? "locked_until, EXTRACT(EPOCH FROM (locked_until - NOW())) AS lock_remaining_sec"
        : "locked_until, NULL AS lock_remaining_sec";

    List<Map<String, Object>> users = db.withTenantTransaction(tenantId, jdbc -> jdbc.queryForList(
        "SELECT id, tenant_id, username, password_hash, role, failed_login_attempts, " + lockCols
            + " FROM users WHERE tenant_id = ? AND username = ?",
        tenantId, username));

    if (users.isEmpty()) {
      CryptoUtils.verifyPassword(body.password(), DUMMY_PASSWORD_HASH);
      auditService.record(
          tenantId, null, username, "ANONYMOUS", "AUTH_LOGIN_FAILED", "user", null,
          Map.of("reason", "USER_NOT_FOUND"), req.getRemoteAddr(), AuthGuard.requestId(req));
      throw new AppException(401, "INVALID_CREDENTIALS", "Invalid username or password");
    }

    Map<String, Object> u = users.get(0);
    String userId = (String) u.get("id");
    String userTenantId = (String) u.get("tenant_id");
    String uname = (String) u.get("username");
    String role = (String) u.get("role");
    String passwordHash = (String) u.get("password_hash");
    int currentFailures = ((Number) u.get("failed_login_attempts")).intValue();

    double remainingSec = 0;
    if (u.get("locked_until") != null) {
      if (db.getDialect() == DbDialect.POSTGRES && u.get("lock_remaining_sec") != null) {
        remainingSec = ((Number) u.get("lock_remaining_sec")).doubleValue();
      } else {
        Instant lockUntil = TenantService.parseDbTimestamp(u.get("locked_until"));
        if (lockUntil != null) {
          remainingSec = Math.ceil((lockUntil.toEpochMilli() - Instant.now().toEpochMilli()) / 1000.0);
        }
      }
    }
    if (u.get("locked_until") != null && remainingSec > 0) {
      int retryAfter = (int) Math.ceil(remainingSec);
      res.setHeader("Retry-After", String.valueOf(retryAfter));
      throw new AppException(
          423,
          "ACCOUNT_LOCKED",
          "Account temporarily locked due to repeated failed login attempts. Try again in "
              + (int) Math.ceil(retryAfter / 60.0) + " minute(s).");
    }

    if (!CryptoUtils.verifyPassword(body.password(), passwordHash)) {
      int nextFailures = currentFailures + 1;
      boolean shouldLock = nextFailures >= props.getLoginMaxFailures();
      db.withTenantTransaction(userTenantId, jdbc -> {
        if (db.getDialect() == DbDialect.POSTGRES) {
          jdbc.update(
              "UPDATE users SET failed_login_attempts = failed_login_attempts + 1, "
                  + "locked_until = CASE WHEN failed_login_attempts + 1 >= ? "
                  + "THEN NOW() + (? * INTERVAL '1 minute') ELSE NULL END WHERE id = ?",
              props.getLoginMaxFailures(), props.getLoginLockoutMinutes(), userId);
        } else {
          String lockIso = shouldLock
              ? Instant.now().plus(props.getLoginLockoutMinutes(), ChronoUnit.MINUTES).toString()
              : null;
          jdbc.update(
              "UPDATE users SET failed_login_attempts = failed_login_attempts + 1, "
                  + "locked_until = CASE WHEN failed_login_attempts + 1 >= ? THEN ? ELSE NULL END WHERE id = ?",
              props.getLoginMaxFailures(), lockIso, userId);
        }
        return null;
      });

      auditService.record(
          userTenantId, userId, uname, role,
          shouldLock ? "AUTH_ACCOUNT_LOCKED" : "AUTH_LOGIN_FAILED", "user", userId,
          Map.of("failedAttempts", nextFailures, "locked", shouldLock),
          req.getRemoteAddr(), AuthGuard.requestId(req));

      if (shouldLock) {
        throw new AppException(
            423,
            "ACCOUNT_LOCKED",
            "Too many failed login attempts. Account locked for "
                + props.getLoginLockoutMinutes() + " minutes.");
      }
      throw new AppException(401, "INVALID_CREDENTIALS", "Invalid username or password");
    }

    String refreshToken = CryptoUtils.generateOpaqueToken(48);
    String csrfToken = CryptoUtils.generateOpaqueToken(24);
    String accessToken = jwtService.signStaffAccessToken(
        new StaffAuthPayload(userId, uname, role, userTenantId));

    db.withTenantTransaction(userTenantId, jdbc -> {
      jdbc.update(
          "UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ? AND tenant_id = ?",
          userId, userTenantId);
      if (db.getDialect() == DbDialect.POSTGRES) {
        jdbc.update(
            "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) "
                + "VALUES (?, ?, ?, NOW() + (? * INTERVAL '1 day'), NOW())",
            UUID.randomUUID().toString(), userId, CryptoUtils.sha256Hex(refreshToken),
            props.getRefreshTokenTtlDays());
      } else {
        Instant now = Instant.now();
        Instant exp = now.plus(props.getRefreshTokenTtlDays(), ChronoUnit.DAYS);
        jdbc.update(
            "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
            UUID.randomUUID().toString(), userId, CryptoUtils.sha256Hex(refreshToken),
            exp.toString(), now.toString());
      }
      return null;
    });

    setAuthCookies(res, accessToken, refreshToken, csrfToken);
    auditService.record(
        userTenantId, userId, uname, role, "AUTH_LOGIN_SUCCESS", "user", userId,
        null, req.getRemoteAddr(), AuthGuard.requestId(req));

    return Map.of(
        "token", accessToken,
        "csrfToken", csrfToken,
        "user", Map.of("id", userId, "username", uname, "role", role, "tenantId", userTenantId));
  }

  @PostMapping("/refresh")
  public Map<String, Object> refresh(
      @RequestBody(required = false) RefreshRequest body,
      HttpServletRequest req,
      HttpServletResponse res) {
    String cookieRefresh = AuthGuard.getCookie(req, AuthGuard.REFRESH_COOKIE_NAME);
    String rawRefresh = (cookieRefresh != null && !cookieRefresh.isBlank())
        ? cookieRefresh
        : (body != null ? body.refreshToken() : null);
    if (rawRefresh == null || rawRefresh.isBlank()) {
      throw new AppException(401, "NO_REFRESH_TOKEN", "Refresh token missing");
    }
    if (cookieRefresh != null) {
      authGuard.verifyCsrfIfStateChanging(req);
    }

    String tokenHash = CryptoUtils.sha256Hex(rawRefresh);
    String now = Instant.now().toString();
    String newRefresh = CryptoUtils.generateOpaqueToken(48);
    String newCsrf = CryptoUtils.generateOpaqueToken(24);

    Map<String, Object> rotated = db.withTransaction(jdbc -> {
      String expiredExpr = db.getDialect() == DbDialect.POSTGRES ? "(rt.expires_at <= NOW())" : "0";
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT rt.id, rt.user_id, rt.expires_at, rt.revoked_at, " + expiredExpr + " AS is_expired, "
              + "u.username, u.role, u.tenant_id "
              + "FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id WHERE rt.token_hash = ?",
          tokenHash);
      if (rows.isEmpty()) {
        throw new AppException(401, "INVALID_REFRESH_TOKEN", "Refresh token is invalid");
      }
      Map<String, Object> rt = rows.get(0);
      boolean expired;
      if (db.getDialect() == DbDialect.POSTGRES) {
        Object v = rt.get("is_expired");
        expired = v instanceof Boolean b ? b : (v instanceof Number n && n.intValue() != 0);
      } else {
        Instant expAt = TenantService.parseDbTimestamp(rt.get("expires_at"));
        expired = expAt != null && !expAt.isAfter(Instant.now());
      }
      if (rt.get("revoked_at") != null || expired) {
        throw new AppException(401, "EXPIRED_REFRESH_TOKEN", "Refresh token expired or revoked");
      }

      String rtId = (String) rt.get("id");
      String uid = (String) rt.get("user_id");
      if (db.getDialect() == DbDialect.POSTGRES) {
        int rev = jdbc.update(
            "UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = ? AND revoked_at IS NULL", rtId);
        if (rev == 0) {
          throw new AppException(401, "EXPIRED_REFRESH_TOKEN", "Refresh token already rotated");
        }
        jdbc.update(
            "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) "
                + "VALUES (?, ?, ?, NOW() + (? * INTERVAL '1 day'), NOW())",
            UUID.randomUUID().toString(), uid, CryptoUtils.sha256Hex(newRefresh),
            props.getRefreshTokenTtlDays());
      } else {
        int rev = jdbc.update(
            "UPDATE refresh_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", now, rtId);
        if (rev == 0) {
          throw new AppException(401, "EXPIRED_REFRESH_TOKEN", "Refresh token already rotated");
        }
        Instant newExp = Instant.now().plus(props.getRefreshTokenTtlDays(), ChronoUnit.DAYS);
        jdbc.update(
            "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
            UUID.randomUUID().toString(), uid, CryptoUtils.sha256Hex(newRefresh), newExp.toString(), now);
      }
      return rt;
    });

    String uid = (String) rotated.get("user_id");
    String uname = (String) rotated.get("username");
    String role = (String) rotated.get("role");
    String tid = (String) rotated.get("tenant_id");
    String accessToken = jwtService.signStaffAccessToken(new StaffAuthPayload(uid, uname, role, tid));

    setAuthCookies(res, accessToken, newRefresh, newCsrf);
    return Map.of(
        "token", accessToken,
        "csrfToken", newCsrf,
        "user", Map.of("id", uid, "username", uname, "role", role, "tenantId", tid));
  }

  @PostMapping("/logout")
  public Map<String, Object> logout(
      @RequestBody(required = false) RefreshRequest body,
      HttpServletRequest req,
      HttpServletResponse res) {
    String cookieRefresh = AuthGuard.getCookie(req, AuthGuard.REFRESH_COOKIE_NAME);
    String tokenToRevoke = (cookieRefresh != null && !cookieRefresh.isBlank())
        ? cookieRefresh
        : (body != null ? body.refreshToken() : null);
    if (cookieRefresh != null) {
      authGuard.verifyCsrfIfStateChanging(req);
    }
    if (tokenToRevoke != null && !tokenToRevoke.isBlank()) {
      String hash = CryptoUtils.sha256Hex(tokenToRevoke);
      String now = Instant.now().toString();
      db.withTransaction(jdbc -> {
        jdbc.update("UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ?", now, hash);
        return null;
      });
    }

    StaffAuthPayload actor = authGuard.extractOptionalStaff(req);
    if (actor != null) {
      auditService.record(
          actor.tenantId(), actor.sub(), actor.username(), actor.role(),
          "AUTH_LOGOUT", "user", actor.sub(), null, req.getRemoteAddr(), AuthGuard.requestId(req));
    }

    clearAuthCookies(res);
    return Map.of("status", "ok");
  }

  @GetMapping("/me")
  public Map<String, Object> me(HttpServletRequest req) {
    StaffAuthPayload user = authGuard.requireStaff(req);
    return Map.of("user", user);
  }

  private void setAuthCookies(
      HttpServletResponse res, String accessToken, String refreshToken, String csrfToken) {
    boolean secure = props.isProduction();
    long refreshSec = props.getRefreshTokenTtlDays() * 86400L;
    res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(AuthGuard.ACCESS_COOKIE_NAME, accessToken)
        .httpOnly(true).sameSite("Lax").secure(secure).path("/api").maxAge(900).build().toString());
    res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(AuthGuard.REFRESH_COOKIE_NAME, refreshToken)
        .httpOnly(true).sameSite("Lax").secure(secure).path("/api/auth").maxAge(refreshSec).build().toString());
    res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(AuthGuard.CSRF_COOKIE_NAME, csrfToken)
        .httpOnly(false).sameSite("Lax").secure(secure).path("/").maxAge(refreshSec).build().toString());
  }

  private void clearAuthCookies(HttpServletResponse res) {
    boolean secure = props.isProduction();
    res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(AuthGuard.ACCESS_COOKIE_NAME, "")
        .httpOnly(true).sameSite("Lax").secure(secure).path("/api").maxAge(0).build().toString());
    res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(AuthGuard.REFRESH_COOKIE_NAME, "")
        .httpOnly(true).sameSite("Lax").secure(secure).path("/api/auth").maxAge(0).build().toString());
    res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(AuthGuard.CSRF_COOKIE_NAME, "")
        .httpOnly(false).sameSite("Lax").secure(secure).path("/").maxAge(0).build().toString());
  }
}
