package com.manasvifoods.canteen.security;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.config.AppProperties;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
@Order(1)
public class SecurityAndRateLimitFilter extends OncePerRequestFilter {

  private static final Pattern DEV_LAN_ORIGIN_RE = Pattern.compile(
      "^http://(10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}|172\\.(1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3}|192\\.168\\.\\d{1,3}\\.\\d{1,3}|localhost|127\\.0\\.0\\.1):(5173|4173)$");

  private static final Set<String> AUTH_RATE_PATHS = Set.of(
      "/api/auth/login",
      "/api/auth/refresh",
      "/api/auth/logout",
      "/api/student/otp/request",
      "/api/student/otp/verify");

  private static final class WindowCounter {
    long windowStartMs;
    int count;

    WindowCounter(long windowStartMs) {
      this.windowStartMs = windowStartMs;
    }
  }

  private final AppProperties props;
  private final ObjectMapper objectMapper;
  private final ConcurrentHashMap<String, WindowCounter> apiBuckets = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<String, WindowCounter> authBuckets = new ConcurrentHashMap<>();

  public SecurityAndRateLimitFilter(AppProperties props, ObjectMapper objectMapper) {
    this.props = props;
    this.objectMapper = objectMapper;
  }

  @Override
  protected void doFilterInternal(
      HttpServletRequest request, HttpServletResponse response, FilterChain chain)
      throws ServletException, IOException {
    String reqId = UUID.randomUUID().toString();
    request.setAttribute(AuthGuard.ATTR_REQUEST_ID, reqId);
    response.setHeader("X-Request-Id", reqId);
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");

    String origin = request.getHeader("Origin");
    if (origin != null && !origin.isBlank()) {
      boolean allowed = props.getAllowedOrigins().contains(origin)
          || ("development".equalsIgnoreCase(props.getNodeEnv()) && DEV_LAN_ORIGIN_RE.matcher(origin).matches());
      if (!allowed) {
        writeJsonError(response, 403, "CORS_FORBIDDEN", "Origin " + origin + " is not allowed by CORS policy");
        return;
      }
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
      response.setHeader("Access-Control-Allow-Credentials", "true");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-CSRF-Token, X-Order-Token, X-Tenant-Slug, X-Print-Agent-Key");
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    }

    if ("OPTIONS".equalsIgnoreCase(request.getMethod())) {
      response.setStatus(HttpServletResponse.SC_NO_CONTENT);
      return;
    }

    String path = request.getRequestURI();
    if (path.startsWith("/api")) {
      String ip = resolveClientIp(request);
      if (!consume(apiBuckets, ip, props.getRateLimitMax())) {
        writeJsonError(response, 429, "RATE_LIMITED", "Too many requests, please try again shortly.");
        return;
      }
      if (AUTH_RATE_PATHS.contains(path) && !consume(authBuckets, ip, props.getAuthRateLimitMax())) {
        writeJsonError(response, 429, "RATE_LIMITED", "Too many login attempts, please wait a minute.");
        return;
      }
    }

    chain.doFilter(request, response);
  }

  private boolean consume(ConcurrentHashMap<String, WindowCounter> map, String key, int max) {
    long now = System.currentTimeMillis();
    long windowMs = props.getRateLimitWindowMs();
    WindowCounter counter = map.computeIfAbsent(key, k -> new WindowCounter(now));
    synchronized (counter) {
      if (now - counter.windowStartMs >= windowMs) {
        counter.windowStartMs = now;
        counter.count = 0;
      }
      counter.count++;
      return counter.count <= max;
    }
  }

  private String resolveClientIp(HttpServletRequest req) {
    String fwd = req.getHeader("X-Forwarded-For");
    if (fwd != null && !fwd.isBlank()) {
      return fwd.split(",")[0].trim();
    }
    return req.getRemoteAddr();
  }

  private void writeJsonError(HttpServletResponse response, int status, String code, String message)
      throws IOException {
    response.setStatus(status);
    response.setContentType("application/json");
    objectMapper.writeValue(response.getWriter(), Map.of("error", code, "message", message));
  }
}
