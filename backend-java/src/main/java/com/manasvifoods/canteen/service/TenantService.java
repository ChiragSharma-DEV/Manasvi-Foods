package com.manasvifoods.canteen.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.db.DbDialect;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;

@Service
public class TenantService {

  public record TenantDto(
      String id,
      String slug,
      String name,
      String timezone,
      String logoUrl,
      String brandColor,
      String gstNumber,
      int gstRateBps,
      Map<String, Object> openingHours,
      Map<String, Object> slotRules,
      int avgPrepMinutes,
      Map<String, Object> printerConfig,
      boolean hasPaymentKeys,
      String paymentKeyIdMasked,
      boolean isActive,
      String createdAt,
      String updatedAt) {}

  public record PrintAgentAuth(String agentId, String tenantId, String name) {}

  private final DbClient db;
  private final AppProperties props;
  private final ObjectMapper objectMapper;

  public TenantService(DbClient db, AppProperties props, ObjectMapper objectMapper) {
    this.db = db;
    this.props = props;
    this.objectMapper = objectMapper;
  }

  private String encryptionSecret() {
    String k = props.getTenantEncryptionKey();
    return (k != null && !k.isBlank()) ? k : props.getJwtSecret();
  }

  public TenantDto resolveTenantBySlugOrId(String slugOrId) {
    String key = (slugOrId != null && !slugOrId.isBlank())
        ? slugOrId.trim().toLowerCase()
        : DatabaseSeeder.DEFAULT_TENANT_SLUG;
    List<Map<String, Object>> rows = db.jdbc().queryForList(
        "SELECT * FROM tenants WHERE slug = ? OR id = ? LIMIT 1", key, key);
    if (rows.isEmpty() && (slugOrId == null || slugOrId.isBlank())) {
      rows = db.jdbc().queryForList(
          "SELECT * FROM tenants WHERE id = ?", DatabaseSeeder.DEFAULT_TENANT_ID);
    }
    if (rows.isEmpty()) {
      throw new AppException(404, "TENANT_NOT_FOUND", "Canteen tenant \"" + slugOrId + "\" not found");
    }
    TenantDto tenant = mapTenantRow(rows.get(0));
    if (!tenant.isActive()) {
      throw new AppException(403, "TENANT_INACTIVE", "This canteen account is currently suspended");
    }
    return tenant;
  }

  public TenantDto getTenantById(String tenantId) {
    List<Map<String, Object>> rows = db.jdbc().queryForList(
        "SELECT * FROM tenants WHERE id = ?", tenantId);
    if (rows.isEmpty()) {
      throw new AppException(404, "TENANT_NOT_FOUND", "Tenant not found");
    }
    return mapTenantRow(rows.get(0));
  }

  public List<TenantDto> listTenants() {
    return db.jdbc().queryForList("SELECT * FROM tenants ORDER BY created_at ASC")
        .stream().map(this::mapTenantRow).toList();
  }

  public Map<String, Object> createTenant(
      String slugIn,
      String name,
      String brandColor,
      String gstNumber,
      Integer gstRateBps,
      String ownerUsername,
      String ownerPassword) {
    String slug = slugIn.trim().toLowerCase();
    Integer exists = db.jdbc().queryForObject(
        "SELECT COUNT(*) FROM tenants WHERE slug = ?", Integer.class, slug);
    if (exists != null && exists > 0) {
      throw new AppException(409, "TENANT_SLUG_TAKEN", "Slug \"" + slug + "\" is already in use");
    }

    String tenantId = "tenant_" + UUID.randomUUID().toString().substring(0, 12);
    String now = Instant.now().toString();
    String rawAgentKey = "mf_pa_" + CryptoUtils.generateOpaqueToken(18);
    String color = (brandColor != null && !brandColor.isBlank()) ? brandColor : "#D97706";
    String gst = gstNumber != null ? gstNumber.trim().toUpperCase() : "";
    int rate = gstRateBps != null ? gstRateBps : 0;

    db.withTransaction(jdbc -> {
      Object activeVal = db.getDialect() == DbDialect.POSTGRES ? true : 1;
      jdbc.update(
          "INSERT INTO tenants (id, slug, name, brand_color, gst_number, gst_rate_bps, avg_prep_minutes, is_active, created_at, updated_at) "
              + "VALUES (?, ?, ?, ?, ?, ?, 4, ?, ?, ?)",
          tenantId, slug, name.trim(), color, gst, rate, activeVal, now, now);
      jdbc.update(
          "INSERT INTO users (id, tenant_id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'OWNER', ?)",
          UUID.randomUUID().toString(), tenantId, ownerUsername.trim(), CryptoUtils.hashPassword(ownerPassword), now);
      jdbc.update(
          "INSERT INTO print_agents (id, tenant_id, name, api_key_hash, key_prefix, paper_width, last_status, is_active, created_at) "
              + "VALUES (?, ?, ?, ?, ?, 80, 'OFFLINE', ?, ?)",
          UUID.randomUUID().toString(),
          tenantId,
          name.trim() + " Printer #1",
          CryptoUtils.sha256Hex(rawAgentKey),
          rawAgentKey.substring(0, 12),
          activeVal,
          now);
      return null;
    });

    return Map.of("tenant", getTenantById(tenantId), "printAgentKey", rawAgentKey);
  }

  public TenantDto updateTenantSettings(String tenantId, Map<String, Object> patch) {
    List<Map<String, Object>> rows = db.jdbc().queryForList(
        "SELECT * FROM tenants WHERE id = ?", tenantId);
    if (rows.isEmpty()) {
      throw new AppException(404, "TENANT_NOT_FOUND", "Tenant not found");
    }
    Map<String, Object> ex = rows.get(0);
    String encPay = (String) ex.get("payment_config_encrypted");
    if (patch.containsKey("paymentKeys")) {
      Object pk = patch.get("paymentKeys");
      if (pk == null) {
        encPay = null;
      } else {
        try {
          encPay = CryptoUtils.encryptTenantSecret(objectMapper.writeValueAsString(pk), encryptionSecret());
        } catch (Exception e) {
          throw new AppException(400, "INVALID_PAYMENT_KEYS", "Invalid payment keys payload");
        }
      }
    }

    String now = Instant.now().toString();
    String name = patch.get("name") instanceof String s ? s.trim() : (String) ex.get("name");
    String tz = patch.get("timezone") instanceof String s ? s.trim()
        : (ex.get("timezone") != null ? (String) ex.get("timezone") : "Asia/Kolkata");
    String logoUrl = patch.get("logoUrl") instanceof String s ? s.trim() : (String) ex.get("logo_url");
    String brandColor = patch.get("brandColor") instanceof String s ? s : (String) ex.get("brand_color");
    String gstNumber = patch.get("gstNumber") instanceof String s ? s.trim().toUpperCase() : (String) ex.get("gst_number");
    int gstRateBps = patch.get("gstRateBps") instanceof Number n ? n.intValue() : ((Number) ex.get("gst_rate_bps")).intValue();
    int avgPrep = patch.get("avgPrepMinutes") instanceof Number n ? n.intValue() : ((Number) ex.get("avg_prep_minutes")).intValue();
    String openingJson = toJsonOrDefault(patch.get("openingHours"), (String) ex.get("opening_hours_json"));
    String slotJson = toJsonOrDefault(patch.get("slotRules"), (String) ex.get("slot_rules_json"));
    String printerJson = toJsonOrDefault(patch.get("printerConfig"), (String) ex.get("printer_config_json"));

    db.jdbc().update(
        "UPDATE tenants SET name = ?, timezone = ?, logo_url = ?, brand_color = ?, gst_number = ?, gst_rate_bps = ?, "
            + "opening_hours_json = ?, slot_rules_json = ?, avg_prep_minutes = ?, printer_config_json = ?, "
            + "payment_config_encrypted = ?, updated_at = ? WHERE id = ?",
        name, tz, logoUrl, brandColor, gstNumber, gstRateBps, openingJson, slotJson, avgPrep, printerJson, encPay, now, tenantId);
    return getTenantById(tenantId);
  }

  public List<Map<String, Object>> listPrintAgents(String tenantId) {
    return db.withTenantTransaction(tenantId, jdbc -> {
      String onlineSql = db.getDialect() == DbDialect.POSTGRES
          ? "SELECT id, tenant_id, name, key_prefix, paper_width, last_heartbeat_at, is_active, "
              + "(last_heartbeat_at IS NOT NULL AND last_heartbeat_at >= NOW() - INTERVAL '20 seconds') AS is_online "
              + "FROM print_agents WHERE tenant_id = ? ORDER BY created_at ASC"
          : "SELECT id, tenant_id, name, key_prefix, paper_width, last_heartbeat_at, is_active, "
              + "(last_heartbeat_at IS NOT NULL AND last_heartbeat_at >= datetime('now', '-20 seconds')) AS is_online "
              + "FROM print_agents WHERE tenant_id = ? ORDER BY created_at ASC";
      return jdbc.queryForList(onlineSql, tenantId).stream().map(r -> {
        boolean active = toBool(r.get("is_active"));
        boolean online = active && toBool(r.get("is_online"));
        Map<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", r.get("id"));
        dto.put("tenantId", r.get("tenant_id"));
        dto.put("name", r.get("name"));
        dto.put("keyPrefix", r.get("key_prefix"));
        dto.put("paperWidth", ((Number) r.get("paper_width")).intValue());
        dto.put("lastHeartbeatAt", r.get("last_heartbeat_at") != null ? String.valueOf(r.get("last_heartbeat_at")) : null);
        dto.put("lastStatus", online ? "ONLINE" : "OFFLINE");
        dto.put("online", online);
        dto.put("isActive", active);
        return dto;
      }).toList();
    });
  }

  public Map<String, Object> createPrintAgent(String tenantId, String name, int paperWidth) {
    String id = UUID.randomUUID().toString();
    String apiKey = "mf_pa_" + CryptoUtils.generateOpaqueToken(18);
    String now = Instant.now().toString();
    db.withTenantTransaction(tenantId, jdbc -> {
      Object activeVal = db.getDialect() == DbDialect.POSTGRES ? true : 1;
      jdbc.update(
          "INSERT INTO print_agents (id, tenant_id, name, api_key_hash, key_prefix, paper_width, last_status, is_active, created_at) "
              + "VALUES (?, ?, ?, ?, ?, ?, 'OFFLINE', ?, ?)",
          id, tenantId, name.trim(), CryptoUtils.sha256Hex(apiKey), apiKey.substring(0, 12), paperWidth, activeVal, now);
      return null;
    });
    Map<String, Object> agent = listPrintAgents(tenantId).stream()
        .filter(a -> id.equals(a.get("id")))
        .findFirst()
        .orElseThrow();
    return Map.of("agent", agent, "apiKey", apiKey);
  }

  public PrintAgentAuth authenticatePrintAgent(String rawKey) {
    String hash = CryptoUtils.sha256Hex(rawKey.trim());
    return db.withTransaction(jdbc -> {
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT id, tenant_id, name, is_active FROM print_agents WHERE api_key_hash = ?", hash);
      if (rows.isEmpty() || !toBool(rows.get(0).get("is_active"))) {
        throw new AppException(401, "INVALID_PRINT_AGENT_KEY", "Invalid or inactive print agent API key");
      }
      Map<String, Object> r = rows.get(0);
      return new PrintAgentAuth((String) r.get("id"), (String) r.get("tenant_id"), (String) r.get("name"));
    });
  }

  public void recordPrintAgentHeartbeat(String agentId, String tenantId, String status) {
    db.withTenantTransaction(tenantId, jdbc -> {
      if (db.getDialect() == DbDialect.POSTGRES) {
        jdbc.update(
            "UPDATE print_agents SET last_heartbeat_at = NOW(), last_status = ? WHERE id = ? AND tenant_id = ?",
            status, agentId, tenantId);
      } else {
        jdbc.update(
            "UPDATE print_agents SET last_heartbeat_at = datetime('now'), last_status = ? WHERE id = ? AND tenant_id = ?",
            status, agentId, tenantId);
      }
      return null;
    });
  }

  private TenantDto mapTenantRow(Map<String, Object> row) {
    boolean hasPayKeys = false;
    String masked = null;
    String enc = (String) row.get("payment_config_encrypted");
    if (enc != null && !enc.isBlank()) {
      hasPayKeys = true;
      try {
        Map<String, Object> dec = objectMapper.readValue(
            CryptoUtils.decryptTenantSecret(enc, encryptionSecret()), new TypeReference<>() {});
        Object kid = dec.get("keyId");
        if (kid instanceof String s && !s.isBlank()) {
          masked = s.substring(0, Math.min(8, s.length())) + "****";
        }
      } catch (Exception ignored) {
        // Keep masked null if encrypted with old key
      }
    }
    return new TenantDto(
        (String) row.get("id"),
        (String) row.get("slug"),
        (String) row.get("name"),
        row.get("timezone") != null ? (String) row.get("timezone") : "Asia/Kolkata",
        row.get("logo_url") != null ? (String) row.get("logo_url") : "",
        row.get("brand_color") != null ? (String) row.get("brand_color") : "#D97706",
        row.get("gst_number") != null ? (String) row.get("gst_number") : "",
        ((Number) row.get("gst_rate_bps")).intValue(),
        safeJson((String) row.get("opening_hours_json"), Map.of("open", "08:00", "close", "20:00")),
        safeJson((String) row.get("slot_rules_json"), Map.of("maxOrdersPerSlot", 50)),
        ((Number) row.get("avg_prep_minutes")).intValue(),
        safeJson((String) row.get("printer_config_json"), Map.of("paperWidth", 80)),
        hasPayKeys,
        masked,
        toBool(row.get("is_active")),
        String.valueOf(row.get("created_at")),
        String.valueOf(row.get("updated_at")));
  }

  private Map<String, Object> safeJson(String raw, Map<String, Object> fallback) {
    if (raw == null || raw.isBlank()) return fallback;
    try {
      return objectMapper.readValue(raw, new TypeReference<>() {});
    } catch (Exception ex) {
      return fallback;
    }
  }

  private String toJsonOrDefault(Object obj, String existing) {
    if (obj == null) return existing;
    try {
      return objectMapper.writeValueAsString(obj);
    } catch (Exception ex) {
      return existing;
    }
  }

  private boolean toBool(Object v) {
    if (v instanceof Boolean b) return b;
    if (v instanceof Number n) return n.intValue() != 0;
    return false;
  }

  public static Instant parseDbTimestamp(Object raw) {
    if (raw == null) return null;
    if (raw instanceof Timestamp ts) return ts.toInstant();
    String s = String.valueOf(raw).trim();
    if (s.isEmpty()) return null;
    try {
      return Instant.parse(s);
    } catch (Exception ex) {
      return Timestamp.valueOf(s.replace("T", " ").replace("Z", "")).toInstant();
    }
  }
}
