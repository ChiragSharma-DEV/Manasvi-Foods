package com.manasvifoods.canteen.db;

import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.config.AppProperties;
import jakarta.annotation.PostConstruct;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.DependsOn;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
@DependsOn("schemaInitializer")
public class DatabaseSeeder {

  private static final Logger log = LoggerFactory.getLogger(DatabaseSeeder.class);
  public static final String DEFAULT_TENANT_ID = "tenant_manasvi";
  public static final String DEFAULT_TENANT_SLUG = "manasvi-foods";

  private record SeedUser(String username, String password, String role) {}

  private record SeedMenuItem(
      String name,
      String description,
      String category,
      int pricePaise,
      boolean available,
      boolean veg,
      Integer dailyStockLimit,
      int lowStockThreshold,
      String imageUrl,
      boolean instant) {
    SeedMenuItem(
        String name,
        String description,
        String category,
        int pricePaise,
        boolean available,
        boolean veg,
        Integer dailyStockLimit,
        int lowStockThreshold,
        String imageUrl) {
      this(name, description, category, pricePaise, available, veg, dailyStockLimit, lowStockThreshold, imageUrl, false);
    }
  }

  private record SeedSlot(String label, String startTime, String endTime, int maxOrders) {}

  private static final List<SeedMenuItem> SAMPLE_MENU = List.of(
      new SeedMenuItem(
          "Masala Dosa",
          "Crispy rice crepe stuffed with spiced potato masala, served with sambar & chutney",
          "South Indian",
          5500,
          true,
          true,
          null,
          5,
          "/images/menu/masala-dosa.png"),
      new SeedMenuItem(
          "Idli Vada Combo",
          "2 steamed idlis + 1 medu vada with hot sambar and coconut chutney",
          "South Indian",
          4500,
          true,
          true,
          null,
          5,
          "/images/menu/idli-vada.png"),
      new SeedMenuItem(
          "Samosa Plate (2 pcs)",
          "Crispy golden samosas with tamarind and mint chutneys",
          "Snacks",
          3000,
          true,
          true,
          80,
          10,
          "/images/menu/samosa-plate.png",
          true),
      new SeedMenuItem(
          "Kanda Poha",
          "Warm flattened rice tossed with peanuts, crispy sev, coriander & lemon",
          "Snacks",
          3000,
          true,
          true,
          80,
          10,
          "/images/menu/poha.jpg",
          true),
      new SeedMenuItem(
          "Dal Kachori (2 pcs)",
          "Flaky golden dal-stuffed kachoris served with mint & tamarind chutney",
          "Snacks",
          3500,
          true,
          true,
          80,
          10,
          "/images/menu/kachori.jpg",
          true),
      new SeedMenuItem(
          "Veg Cheese Sandwich",
          "Grilled sandwich with cucumber, tomato, capsicum, cheese & green chutney",
          "Snacks",
          5000,
          true,
          true,
          60,
          8,
          "/images/menu/veg-cheese-sandwich.png"),
      new SeedMenuItem(
          "Paneer Tikka Roll",
          "Flaky paratha wrapped around smoky paneer tikka & pickled onions",
          "Rolls & Combos",
          7500,
          true,
          true,
          40,
          5,
          "/images/menu/paneer-tikka-roll.png"),
      new SeedMenuItem(
          "Veg Fried Rice + Manchurian",
          "Wok-tossed veg fried rice paired with spicy veg manchurian gravy",
          "Meals",
          9000,
          true,
          true,
          null,
          5,
          "/images/menu/veg-fried-rice-manchurian.png"),
      new SeedMenuItem(
          "Chole Bhature",
          "2 fluffy bhaturas served with rich Amritsari chole & pickle",
          "Meals",
          8000,
          true,
          true,
          50,
          6,
          "/images/menu/chole-bhature.png"),
      new SeedMenuItem(
          "Masala Chai",
          "Freshly brewed cardamom & ginger milk tea",
          "Beverages",
          1500,
          true,
          true,
          null,
          10,
          "/images/menu/masala-chai.png"),
      new SeedMenuItem(
          "Cold Coffee",
          "Chilled blended espresso with milk and chocolate drizzle",
          "Beverages",
          4500,
          true,
          true,
          50,
          5,
          "/images/menu/cold-coffee.png"),
      new SeedMenuItem(
          "Fresh Lime Soda",
          "Sparkling sweet-salted nimbu pani with mint",
          "Beverages",
          2500,
          true,
          true,
          null,
          5,
          "/images/menu/fresh-lime-soda.png"));

  private static final List<SeedSlot> DEFAULT_SLOTS = List.of(
      new SeedSlot("10:30 – 10:45 Morning Break", "10:30", "10:45", 40),
      new SeedSlot("12:30 – 13:00 Lunch Rush 1", "12:30", "13:00", 60),
      new SeedSlot("13:00 – 13:30 Lunch Rush 2", "13:00", "13:30", 60),
      new SeedSlot("16:00 – 16:15 Evening Tea Break", "16:00", "16:15", 40));

  private final DbClient db;
  private final AppProperties props;

  public DatabaseSeeder(DbClient db, AppProperties props) {
    this.db = db;
    this.props = props;
  }

  @PostConstruct
  public void seedIfEmpty() {
    String now = Instant.now().toString();
    int usersAdded = db.withTransaction(jdbc -> seedCore(jdbc, now));
    ensureTodayPickupSlots(DEFAULT_TENANT_ID, currentCanteenDate());
    log.info("[Seed] Ready ({}). Users added: {}", db.getDialect().wireName(), usersAdded);
  }

  private int seedCore(JdbcTemplate jdbc, String now) {
    String insertTenantSql = db.getDialect() == DbDialect.POSTGRES
        ? "INSERT INTO tenants (id, slug, name, brand_color, avg_prep_minutes, created_at, updated_at) "
            + "VALUES (?, ?, ?, '#D97706', 4, NOW(), NOW()) ON CONFLICT (id) DO NOTHING"
        : "INSERT OR IGNORE INTO tenants (id, slug, name, brand_color, avg_prep_minutes, created_at, updated_at) "
            + "VALUES (?, ?, ?, '#D97706', 4, ?, ?)";

    if (db.getDialect() == DbDialect.POSTGRES) {
      jdbc.update(insertTenantSql, DEFAULT_TENANT_ID, DEFAULT_TENANT_SLUG, props.getCanteenName());
    } else {
      jdbc.update(insertTenantSql, DEFAULT_TENANT_ID, DEFAULT_TENANT_SLUG, props.getCanteenName(), now, now);
    }

    List<SeedUser> users = List.of(
        new SeedUser("superadmin", props.getSuperAdminDefaultPassword(), "SUPER_ADMIN"),
        new SeedUser("admin", props.getAdminDefaultPassword(), "OWNER"),
        new SeedUser("manager", props.getAdminDefaultPassword(), "MANAGER"),
        new SeedUser("staff", props.getStaffDefaultPassword(), "STAFF"));

    int createdUsers = 0;
    for (SeedUser u : users) {
      Integer cnt = jdbc.queryForObject(
          "SELECT COUNT(*) FROM users WHERE tenant_id = ? AND username = ?",
          Integer.class,
          DEFAULT_TENANT_ID,
          u.username());
      if (cnt == null || cnt == 0) {
        jdbc.update(
            "INSERT INTO users (id, tenant_id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            UUID.randomUUID().toString(),
            DEFAULT_TENANT_ID,
            u.username(),
            CryptoUtils.hashPassword(u.password()),
            u.role(),
            now);
        createdUsers++;
      }
    }

    Integer agentCnt = jdbc.queryForObject(
        "SELECT COUNT(*) FROM print_agents WHERE tenant_id = ?", Integer.class, DEFAULT_TENANT_ID);
    if (agentCnt == null || agentCnt == 0) {
      String key = props.getPrintAgentDefaultKey();
      String prefix = key.substring(0, Math.min(10, key.length()));
      jdbc.update(
          "INSERT INTO print_agents (id, tenant_id, name, api_key_hash, key_prefix, paper_width, last_status, is_active, created_at) "
              + "VALUES (?, ?, ?, ?, ?, 80, 'OFFLINE', ?, ?)",
          UUID.randomUUID().toString(),
          DEFAULT_TENANT_ID,
          "Counter Thermal Printer #1",
          CryptoUtils.sha256Hex(key),
          prefix,
          dbBool(true),
          now);
    }

    Integer menuCnt = jdbc.queryForObject(
        "SELECT COUNT(*) FROM menu_items WHERE tenant_id = ?", Integer.class, DEFAULT_TENANT_ID);
    if (menuCnt == null || menuCnt == 0) {
      for (SeedMenuItem item : SAMPLE_MENU) {
        jdbc.update(
            "INSERT INTO menu_items (id, tenant_id, name, description, category, price_paise, is_available, "
                + "is_veg, daily_stock_limit, remaining_stock, low_stock_threshold, is_instant, image_url, created_at, updated_at) "
                + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            UUID.randomUUID().toString(),
            DEFAULT_TENANT_ID,
            item.name(),
            item.description(),
            item.category(),
            item.pricePaise(),
            dbBool(item.available()),
            dbBool(item.veg()),
            item.dailyStockLimit(),
            item.dailyStockLimit(),
            item.lowStockThreshold(),
            dbBool(item.instant()),
            item.imageUrl(),
            now,
            now);
      }
    } else {
      // Ensure default instant counter-grab items (Samosa, Poha, Kachori) exist & are flagged on upgraded DBs
      for (SeedMenuItem item : SAMPLE_MENU) {
        if (!item.instant()) continue;
        Integer exists = jdbc.queryForObject(
            "SELECT COUNT(*) FROM menu_items WHERE tenant_id = ? AND name = ?",
            Integer.class, DEFAULT_TENANT_ID, item.name());
        if (exists == null || exists == 0) {
          jdbc.update(
              "INSERT INTO menu_items (id, tenant_id, name, description, category, price_paise, is_available, "
                  + "is_veg, daily_stock_limit, remaining_stock, low_stock_threshold, is_instant, image_url, created_at, updated_at) "
                  + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
              UUID.randomUUID().toString(),
              DEFAULT_TENANT_ID,
              item.name(),
              item.description(),
              item.category(),
              item.pricePaise(),
              dbBool(item.available()),
              dbBool(item.veg()),
              item.dailyStockLimit(),
              item.dailyStockLimit(),
              item.lowStockThreshold(),
              dbBool(true),
              item.imageUrl(),
              now,
              now);
        }
      }
      jdbc.update(
          "UPDATE menu_items SET is_instant = ? WHERE tenant_id = ? AND ("
              + "LOWER(name) LIKE '%samosa%' OR LOWER(name) LIKE '%poha%' OR LOWER(name) LIKE '%kachori%')",
          dbBool(true), DEFAULT_TENANT_ID);
    }
    return createdUsers;
  }

  public void ensureTodayPickupSlots(String tenantId, String slotDate) {
    db.withTenantTransaction(tenantId, jdbc -> {
      Integer count = jdbc.queryForObject(
          "SELECT COUNT(*) FROM pickup_slots WHERE tenant_id = ? AND slot_date = ?",
          Integer.class,
          tenantId,
          slotDate);
      if (count != null && count > 0) {
        return null;
      }
      String now = Instant.now().toString();
      String sql = db.getDialect() == DbDialect.POSTGRES
          ? "INSERT INTO pickup_slots (id, tenant_id, slot_date, label, start_time, end_time, max_orders, booked_count, is_active, created_at) "
              + "VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NOW()) ON CONFLICT (tenant_id, slot_date, start_time, end_time) DO NOTHING"
          : "INSERT OR IGNORE INTO pickup_slots (id, tenant_id, slot_date, label, start_time, end_time, max_orders, booked_count, is_active, created_at) "
              + "VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)";
      for (SeedSlot s : DEFAULT_SLOTS) {
        if (db.getDialect() == DbDialect.POSTGRES) {
          jdbc.update(
              sql,
              UUID.randomUUID().toString(),
              tenantId,
              slotDate,
              s.label(),
              s.startTime(),
              s.endTime(),
              s.maxOrders(),
              true);
        } else {
          jdbc.update(
              sql,
              UUID.randomUUID().toString(),
              tenantId,
              slotDate,
              s.label(),
              s.startTime(),
              s.endTime(),
              s.maxOrders(),
              1,
              now);
        }
      }
      return null;
    });
  }

  private Object dbBool(boolean val) {
    return db.getDialect() == DbDialect.POSTGRES ? val : (val ? 1 : 0);
  }

  private String currentCanteenDate() {
    return LocalDate.now(ZoneId.of(props.getCanteenTimezone())).toString();
  }
}
