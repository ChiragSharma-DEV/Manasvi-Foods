package com.manasvifoods.canteen.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.db.DbClient;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;

@Service
public class AuditService {

  private final DbClient db;
  private final ObjectMapper objectMapper;

  public AuditService(DbClient db, ObjectMapper objectMapper) {
    this.db = db;
    this.objectMapper = objectMapper;
  }

  public void record(
      String tenantId,
      String actorUserId,
      String actorUsername,
      String actorRole,
      String action,
      String entityType,
      String entityId,
      Map<String, Object> details,
      String ipAddress,
      String requestId) {
    String id = UUID.randomUUID().toString();
    String now = Instant.now().toString();
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    String detailsJson = null;
    if (details != null) {
      try {
        detailsJson = objectMapper.writeValueAsString(details);
      } catch (Exception ignored) {
        detailsJson = "{}";
      }
    }
    String finalDetailsJson = detailsJson;
    db.withTenantTransaction(tid, jdbc -> {
      jdbc.update(
          "INSERT INTO audit_logs (id, tenant_id, actor_user_id, actor_username, actor_role, action, "
              + "entity_type, entity_id, details_json, ip_address, request_id, created_at) "
              + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          id,
          tid,
          actorUserId,
          actorUsername,
          actorRole,
          action,
          entityType,
          entityId,
          finalDetailsJson,
          ipAddress,
          requestId,
          now);
      return null;
    });
  }

  public Map<String, Object> listLogs(
      String tenantId, String action, String actor, Integer limitIn, Integer offsetIn) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    int limit = Math.min(200, Math.max(1, limitIn != null ? limitIn : 50));
    int offset = Math.max(0, offsetIn != null ? offsetIn : 0);

    return db.withTenantTransaction(tid, jdbc -> {
      List<Object> params = new ArrayList<>();
      params.add(tid);
      StringBuilder where = new StringBuilder("WHERE tenant_id = ?");
      if (action != null && !action.isBlank()) {
        where.append(" AND action = ?");
        params.add(action.trim());
      }
      if (actor != null && !actor.isBlank()) {
        where.append(" AND LOWER(actor_username) LIKE ?");
        params.add("%" + actor.trim().toLowerCase() + "%");
      }

      Integer total = jdbc.queryForObject(
          "SELECT COUNT(*) FROM audit_logs " + where, Integer.class, params.toArray());

      List<Object> rowParams = new ArrayList<>(params);
      rowParams.add(limit);
      rowParams.add(offset);
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT * FROM audit_logs " + where + " ORDER BY created_at DESC LIMIT ? OFFSET ?",
          rowParams.toArray());

      List<Map<String, Object>> logs = rows.stream().map(r -> {
        Map<String, Object> item = new LinkedHashMap<>();
        item.put("id", r.get("id"));
        item.put("tenantId", r.get("tenant_id"));
        item.put("actorUserId", r.get("actor_user_id"));
        item.put("actorUsername", r.get("actor_username"));
        item.put("actorRole", r.get("actor_role"));
        item.put("action", r.get("action"));
        item.put("entityType", r.get("entity_type"));
        item.put("entityId", r.get("entity_id"));
        item.put("details", parseJsonMap((String) r.get("details_json")));
        item.put("ipAddress", r.get("ip_address"));
        item.put("requestId", r.get("request_id"));
        item.put("createdAt", String.valueOf(r.get("created_at")));
        return item;
      }).toList();

      return Map.of("logs", logs, "total", total != null ? total : 0);
    });
  }

  private Map<String, Object> parseJsonMap(String raw) {
    if (raw == null || raw.isBlank()) {
      return null;
    }
    try {
      return objectMapper.readValue(raw, new TypeReference<>() {});
    } catch (Exception ex) {
      return null;
    }
  }
}
