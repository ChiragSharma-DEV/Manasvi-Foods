package com.manasvifoods.canteen.common;

import com.manasvifoods.canteen.config.AppProperties;
import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Date;
import javax.crypto.SecretKey;
import org.springframework.stereotype.Component;

@Component
public class JwtService {

  public record StaffAuthPayload(String sub, String username, String role, String tenantId) {}

  public record StudentTokenPayload(String sub, String tenantId, String phone, String name) {}

  private final AppProperties props;

  public JwtService(AppProperties props) {
    this.props = props;
  }

  private SecretKey signingKey() {
    byte[] raw = props.getJwtSecret().getBytes(StandardCharsets.UTF_8);
    if (raw.length >= 32) {
      return Keys.hmacShaKeyFor(raw);
    }
    try {
      byte[] padded = MessageDigest.getInstance("SHA-256").digest(raw);
      return Keys.hmacShaKeyFor(padded);
    } catch (Exception ex) {
      throw new IllegalStateException(ex);
    }
  }

  public String signStaffAccessToken(StaffAuthPayload payload) {
    Instant now = Instant.now();
    Instant exp = now.plus(props.getJwtAccessExpiresMinutes(), ChronoUnit.MINUTES);
    return Jwts.builder()
        .subject(payload.sub())
        .claim("username", payload.username())
        .claim("role", payload.role())
        .claim("tenantId", payload.tenantId())
        .issuedAt(Date.from(now))
        .expiration(Date.from(exp))
        .signWith(signingKey(), Jwts.SIG.HS256)
        .compact();
  }

  public StaffAuthPayload verifyStaffAccessToken(String token) {
    Claims c = Jwts.parser().verifyWith(signingKey()).build().parseSignedClaims(token).getPayload();
    String sub = c.getSubject();
    String username = c.get("username", String.class);
    String role = c.get("role", String.class);
    String tenantId = c.get("tenantId", String.class);
    if (sub == null || username == null || role == null || tenantId == null || "STUDENT".equals(role)) {
      throw new AppException(401, "UNAUTHORIZED", "Invalid staff token");
    }
    return new StaffAuthPayload(sub, username, role, tenantId);
  }

  public String signStudentToken(StudentTokenPayload payload) {
    Instant now = Instant.now();
    Instant exp = now.plus(30, ChronoUnit.DAYS);
    return Jwts.builder()
        .subject(payload.sub())
        .claim("tenantId", payload.tenantId())
        .claim("phone", payload.phone())
        .claim("name", payload.name())
        .claim("role", "STUDENT")
        .issuedAt(Date.from(now))
        .expiration(Date.from(exp))
        .signWith(signingKey(), Jwts.SIG.HS256)
        .compact();
  }

  public StudentTokenPayload verifyStudentToken(String token) {
    Claims c = Jwts.parser().verifyWith(signingKey()).build().parseSignedClaims(token).getPayload();
    String role = c.get("role", String.class);
    String sub = c.getSubject();
    String tenantId = c.get("tenantId", String.class);
    String phone = c.get("phone", String.class);
    String name = c.get("name", String.class);
    if (!"STUDENT".equals(role) || sub == null || tenantId == null || phone == null) {
      throw new AppException(401, "UNAUTHORIZED", "Invalid student token");
    }
    return new StudentTokenPayload(sub, tenantId, phone, name != null ? name : "Student");
  }

  public String signOrderAccessToken(String orderId, String tenantId) {
    Instant now = Instant.now();
    Instant exp = now.plus(24, ChronoUnit.HOURS);
    return Jwts.builder()
        .subject(orderId)
        .claim("tenantId", tenantId)
        .claim("typ", "order_access")
        .issuedAt(Date.from(now))
        .expiration(Date.from(exp))
        .signWith(signingKey(), Jwts.SIG.HS256)
        .compact();
  }

  public boolean verifyOrderAccessToken(String token, String expectedOrderId, String expectedTenantId) {
    try {
      Claims c = Jwts.parser().verifyWith(signingKey()).build().parseSignedClaims(token).getPayload();
      return "order_access".equals(c.get("typ", String.class))
          && expectedOrderId.equals(c.getSubject())
          && expectedTenantId.equals(c.get("tenantId", String.class));
    } catch (Exception ex) {
      return false;
    }
  }
}
