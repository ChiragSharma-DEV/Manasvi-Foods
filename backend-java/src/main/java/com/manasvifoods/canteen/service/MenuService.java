package com.manasvifoods.canteen.service;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.db.DatabaseSeeder;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.db.DbDialect;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;

@Service
public class MenuService {

  private final DbClient db;
  private final RealtimeBus realtimeBus;

  public MenuService(DbClient db, RealtimeBus realtimeBus) {
    this.db = db;
    this.realtimeBus = realtimeBus;
  }

  public List<Map<String, Object>> listMenu(boolean onlyAvailable, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    return db.withTenantTransaction(tid, jdbc -> {
      List<Map<String, Object>> rows;
      if (onlyAvailable) {
        rows = jdbc.queryForList(
            "SELECT * FROM menu_items WHERE tenant_id = ? AND is_available = ? ORDER BY category ASC, name ASC",
            tid, dbBool(true));
      } else {
        rows = jdbc.queryForList(
            "SELECT * FROM menu_items WHERE tenant_id = ? ORDER BY category ASC, name ASC", tid);
      }
      return rows.stream().map(this::mapMenuRow).toList();
    });
  }

  public Map<String, Object> createItem(Map<String, Object> input, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    String id = UUID.randomUUID().toString();
    String now = Instant.now().toString();
    String name = String.valueOf(input.get("name")).trim();
    String description = input.get("description") != null ? String.valueOf(input.get("description")).trim() : "";
    String category = String.valueOf(input.get("category")).trim();
    int pricePaise = ((Number) input.get("pricePaise")).intValue();
    Integer dailyLimit = input.get("dailyStockLimit") instanceof Number n ? n.intValue() : null;
    Integer remaining = input.containsKey("remainingStock")
        ? (input.get("remainingStock") instanceof Number n ? n.intValue() : null)
        : dailyLimit;
    boolean reqAvail = input.get("isAvailable") instanceof Boolean b ? b : true;
    boolean available = (remaining != null && remaining <= 0) ? false : reqAvail;
    boolean isVeg = input.get("isVeg") instanceof Boolean b ? b : true;
    boolean isInstant = input.get("isInstant") instanceof Boolean b ? b : false;
    int threshold = input.get("lowStockThreshold") instanceof Number n ? n.intValue() : 5;
    String imageUrl = input.get("imageUrl") != null ? String.valueOf(input.get("imageUrl")).trim() : "";

    db.withTenantTransaction(tid, jdbc -> {
      jdbc.update(
          "INSERT INTO menu_items (id, tenant_id, name, description, category, price_paise, is_available, "
              + "is_veg, daily_stock_limit, remaining_stock, low_stock_threshold, is_instant, image_url, created_at, updated_at) "
              + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          id, tid, name, description, category, pricePaise, dbBool(available), dbBool(isVeg),
          dailyLimit, remaining, threshold, dbBool(isInstant), imageUrl, now, now);
      return null;
    });

    Map<String, Object> created = getItemById(id, tid);
    realtimeBus.publishMenuUpdated(tid);
    return created;
  }

  public Map<String, Object> updateItem(String id, Map<String, Object> patch, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    String now = Instant.now().toString();

    Map<String, Object> updated = db.withTenantTransaction(tid, jdbc -> {
      String lockSuffix = db.getDialect() == DbDialect.POSTGRES ? " FOR UPDATE" : "";
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT * FROM menu_items WHERE id = ? AND tenant_id = ?" + lockSuffix, id, tid);
      if (rows.isEmpty()) {
        throw new AppException(404, "MENU_ITEM_NOT_FOUND", "Menu item not found");
      }
      Map<String, Object> ex = rows.get(0);

      String name = patch.get("name") instanceof String s ? s.trim() : (String) ex.get("name");
      String desc = patch.get("description") instanceof String s ? s.trim() : (String) ex.get("description");
      String cat = patch.get("category") instanceof String s ? s.trim() : (String) ex.get("category");
      int price = patch.get("pricePaise") instanceof Number n ? n.intValue() : ((Number) ex.get("price_paise")).intValue();
      boolean veg = patch.get("isVeg") instanceof Boolean b ? b : toBool(ex.get("is_veg"));
      boolean isInstant = patch.get("isInstant") instanceof Boolean b ? b : toBool(ex.get("is_instant"));
      Integer exDaily = ex.get("daily_stock_limit") != null ? ((Number) ex.get("daily_stock_limit")).intValue() : null;
      Integer exRem = ex.get("remaining_stock") != null ? ((Number) ex.get("remaining_stock")).intValue() : null;

      Integer nextDaily = patch.containsKey("dailyStockLimit")
          ? (patch.get("dailyStockLimit") instanceof Number n ? n.intValue() : null)
          : exDaily;
      Integer nextRem = patch.containsKey("remainingStock")
          ? (patch.get("remainingStock") instanceof Number n ? n.intValue() : null)
          : exRem;
      if (patch.containsKey("dailyStockLimit") && !patch.containsKey("remainingStock")) {
        nextRem = nextDaily;
      }

      boolean hasAvailPatch = patch.get("isAvailable") instanceof Boolean;
      boolean reqAvail = hasAvailPatch ? (Boolean) patch.get("isAvailable") : toBool(ex.get("is_available"));
      boolean nextAvail = (nextRem != null && nextRem <= 0) ? false : reqAvail;
      int threshold = patch.get("lowStockThreshold") instanceof Number n
          ? n.intValue() : ((Number) ex.get("low_stock_threshold")).intValue();
      String imageUrl = patch.get("imageUrl") instanceof String s ? s.trim() : (String) ex.get("image_url");

      if (hasAvailPatch) {
        jdbc.update(
            "UPDATE menu_items SET name = ?, description = ?, category = ?, price_paise = ?, is_available = ?, "
                + "is_veg = ?, daily_stock_limit = ?, remaining_stock = ?, low_stock_threshold = ?, is_instant = ?, "
                + "image_url = ?, updated_at = ?, manually_unavailable = ? WHERE id = ? AND tenant_id = ?",
            name, desc, cat, price, dbBool(nextAvail), dbBool(veg), nextDaily, nextRem, threshold, dbBool(isInstant),
            imageUrl, now, dbBool(!reqAvail), id, tid);
      } else {
        jdbc.update(
            "UPDATE menu_items SET name = ?, description = ?, category = ?, price_paise = ?, is_available = ?, "
                + "is_veg = ?, daily_stock_limit = ?, remaining_stock = ?, low_stock_threshold = ?, is_instant = ?, "
                + "image_url = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
            name, desc, cat, price, dbBool(nextAvail), dbBool(veg), nextDaily, nextRem, threshold, dbBool(isInstant),
            imageUrl, now, id, tid);
      }

      List<Map<String, Object>> after = jdbc.queryForList(
          "SELECT * FROM menu_items WHERE id = ? AND tenant_id = ?", id, tid);
      return mapMenuRow(after.get(0));
    });

    realtimeBus.publishMenuUpdated(tid);
    return updated;
  }

  public int resetDailyStocks(String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    String now = Instant.now().toString();
    int count = db.withTenantTransaction(tid, jdbc -> jdbc.update(
        "UPDATE menu_items SET remaining_stock = daily_stock_limit, is_available = ?, manually_unavailable = ?, updated_at = ? "
            + "WHERE tenant_id = ? AND daily_stock_limit IS NOT NULL",
        dbBool(true), dbBool(false), now, tid));
    realtimeBus.publishMenuUpdated(tid);
    return count;
  }

  public Map<String, Object> getItemById(String id, String tenantId) {
    String tid = tenantId != null ? tenantId : DatabaseSeeder.DEFAULT_TENANT_ID;
    return db.withTenantTransaction(tid, jdbc -> {
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT * FROM menu_items WHERE id = ? AND tenant_id = ?", id, tid);
      if (rows.isEmpty()) {
        throw new AppException(404, "MENU_ITEM_NOT_FOUND", "Menu item not found");
      }
      return mapMenuRow(rows.get(0));
    });
  }

  private Map<String, Object> mapMenuRow(Map<String, Object> r) {
    Integer rem = r.get("remaining_stock") != null ? ((Number) r.get("remaining_stock")).intValue() : null;
    int threshold = r.get("low_stock_threshold") != null ? ((Number) r.get("low_stock_threshold")).intValue() : 5;
    Map<String, Object> dto = new LinkedHashMap<>();
    dto.put("id", r.get("id"));
    dto.put("tenantId", r.get("tenant_id"));
    dto.put("name", r.get("name"));
    dto.put("description", r.get("description"));
    dto.put("category", r.get("category"));
    dto.put("pricePaise", ((Number) r.get("price_paise")).intValue());
    dto.put("isAvailable", toBool(r.get("is_available")));
    dto.put("isVeg", r.get("is_veg") == null || toBool(r.get("is_veg")));
    dto.put("isInstant", r.get("is_instant") != null && toBool(r.get("is_instant")));
    dto.put("dailyStockLimit", r.get("daily_stock_limit") != null ? ((Number) r.get("daily_stock_limit")).intValue() : null);
    dto.put("remainingStock", rem);
    dto.put("lowStockThreshold", threshold);
    dto.put("imageUrl", r.get("image_url") != null ? r.get("image_url") : "");
    dto.put("isLowStock", rem != null && rem <= threshold);
    dto.put("createdAt", String.valueOf(r.get("created_at")));
    dto.put("updatedAt", String.valueOf(r.get("updated_at")));
    return dto;
  }

  private Object dbBool(boolean v) {
    return db.getDialect() == DbDialect.POSTGRES ? v : (v ? 1 : 0);
  }

  private boolean toBool(Object v) {
    if (v instanceof Boolean b) return b;
    if (v instanceof Number n) return n.intValue() != 0;
    return false;
  }
}
