package com.manasvifoods.canteen.security;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.common.JwtService;
import com.manasvifoods.canteen.common.JwtService.StaffAuthPayload;
import com.manasvifoods.canteen.common.JwtService.StudentTokenPayload;
import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.service.TenantService.TenantDto;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Set;
import org.springframework.stereotype.Component;

@Component
public class AuthGuard {

  public static final String ATTR_TENANT = "mf_tenant";
  public static final String ATTR_REQUEST_ID = "mf_request_id";

  public static final String ACCESS_COOKIE_NAME = "mf_access_token";
  public static final String REFRESH_COOKIE_NAME = "mf_refresh_token";
  public static final String CSRF_COOKIE_NAME = "mf_csrf_token";
  public static final String STUDENT_COOKIE_NAME = "mf_student_token";
  private static final Set<String> STATE_CHANGING = Set.of("POST", "PUT", "PATCH", "DELETE");

  private final JwtService jwtService;

  public AuthGuard(JwtService jwtService) {
    this.jwtService = jwtService;
  }

  public static String tenantId(HttpServletRequest req) {
    TenantDto t = (TenantDto) req.getAttribute(ATTR_TENANT);
    return t != null ? t.id() : DatabaseSeeder.DEFAULT_TENANT_ID;
  }

  public static TenantDto tenant(HttpServletRequest req) {
    return (TenantDto) req.getAttribute(ATTR_TENANT);
  }

  public static String requestId(HttpServletRequest req) {
    Object id = req.getAttribute(ATTR_REQUEST_ID);
    return id != null ? String.valueOf(id) : null;
  }

  public static String getCookie(HttpServletRequest req, String name) {
    Cookie[] cookies = req.getCookies();
    if (cookies == null) return null;
    for (Cookie c : cookies) {
      if (name.equals(c.getName()) && c.getValue() != null && !c.getValue().isBlank()) {
        return c.getValue();
      }
    }
    return null;
  }

  public void verifyCsrfIfStateChanging(HttpServletRequest req) {
    if (!STATE_CHANGING.contains(req.getMethod().toUpperCase())) {
      return;
    }
    String cookieToken = getCookie(req, CSRF_COOKIE_NAME);
    String headerToken = req.getHeader("X-CSRF-Token");
    if (cookieToken == null || headerToken == null || !CryptoUtils.timingSafeEqual(cookieToken, headerToken)) {
      throw new AppException(403, "CSRF_INVALID", "Invalid or missing CSRF token");
    }
  }

  public StaffAuthPayload requireStaff(HttpServletRequest req, String... allowedRoles) {
    String authHeader = req.getHeader("Authorization");
    String token = null;
    boolean fromCookie = false;
    if (authHeader != null && authHeader.startsWith("Bearer ")) {
      token = authHeader.substring("Bearer ".length()).trim();
    } else {
      String cookie = getCookie(req, ACCESS_COOKIE_NAME);
      if (cookie != null) {
        token = cookie;
        fromCookie = true;
      }
    }
    if (token == null || token.isBlank()) {
      throw new AppException(401, "UNAUTHORIZED", "Authentication required");
    }
    if (fromCookie) {
      verifyCsrfIfStateChanging(req);
    }

    StaffAuthPayload payload;
    try {
      payload = jwtService.verifyStaffAccessToken(token);
    } catch (AppException ex) {
      throw ex;
    } catch (Exception ex) {
      throw new AppException(401, "UNAUTHORIZED", "Invalid or expired token");
    }

    if (allowedRoles != null && allowedRoles.length > 0) {
      boolean matched = false;
      for (String role : allowedRoles) {
        if (role.equals(payload.role())) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        throw new AppException(403, "FORBIDDEN", "Insufficient permissions");
      }
    }

    TenantDto tenant = tenant(req);
    if (!"SUPER_ADMIN".equals(payload.role()) && tenant != null && !tenant.id().equals(payload.tenantId())) {
      throw new AppException(403, "TENANT_MISMATCH", "Access denied for this canteen tenant");
    }
    return payload;
  }

  public StaffAuthPayload extractOptionalStaff(HttpServletRequest req) {
    String authHeader = req.getHeader("Authorization");
    String raw = (authHeader != null && authHeader.startsWith("Bearer "))
        ? authHeader.substring("Bearer ".length()).trim()
        : getCookie(req, ACCESS_COOKIE_NAME);
    if (raw == null || raw.isBlank()) {
      return null;
    }
    try {
      return jwtService.verifyStaffAccessToken(raw);
    } catch (Exception ex) {
      return null;
    }
  }

  public StudentTokenPayload extractOptionalStudent(HttpServletRequest req, boolean requireCsrfOnCookie) {
    String authHeader = req.getHeader("Authorization");
    String token = null;
    boolean fromCookie = false;
    if (authHeader != null && authHeader.startsWith("Bearer ")) {
      token = authHeader.substring("Bearer ".length()).trim();
    } else {
      String cookie = getCookie(req, STUDENT_COOKIE_NAME);
      if (cookie != null) {
        token = cookie;
        fromCookie = true;
      }
    }
    if (token == null || token.isBlank()) {
      return null;
    }
    if (fromCookie && requireCsrfOnCookie) {
      verifyCsrfIfStateChanging(req);
    }
    try {
      return jwtService.verifyStudentToken(token);
    } catch (Exception ex) {
      return null;
    }
  }
}
