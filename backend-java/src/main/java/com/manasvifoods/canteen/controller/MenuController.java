package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.JwtService.StaffAuthPayload;
import com.manasvifoods.canteen.security.AuthGuard;
import com.manasvifoods.canteen.service.AuditService;
import com.manasvifoods.canteen.service.MenuService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/menu")
public class MenuController {

  public record CreateMenuRequest(
      @NotBlank @Size(min = 2, max = 100) String name,
      @Size(max = 300) String description,
      @NotBlank @Size(min = 2, max = 50) String category,
      @NotNull @Positive @Max(1000000) Integer pricePaise,
      Boolean isAvailable,
      Boolean isVeg,
      Boolean isInstant,
      @Min(0) @Max(10000) Integer dailyStockLimit,
      @Min(0) @Max(10000) Integer remainingStock,
      @Min(1) @Max(500) Integer lowStockThreshold,
      @Size(max = 500) String imageUrl) {}

  private final MenuService menuService;
  private final AuthGuard authGuard;
  private final AuditService auditService;

  public MenuController(MenuService menuService, AuthGuard authGuard, AuditService auditService) {
    this.menuService = menuService;
    this.authGuard = authGuard;
    this.auditService = auditService;
  }

  @GetMapping
  public Map<String, Object> listMenu(
      @RequestParam(value = "available", required = false) String available,
      HttpServletRequest req) {
    boolean onlyAvailable = "true".equalsIgnoreCase(available);
    return Map.of("items", menuService.listMenu(onlyAvailable, AuthGuard.tenantId(req)));
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> createItem(
      @Valid @RequestBody CreateMenuRequest body, HttpServletRequest req) {
    StaffAuthPayload actor = authGuard.requireStaff(req, "OWNER", "MANAGER", "SUPER_ADMIN");
    validateImageUrl(body.imageUrl());
    String tenantId = AuthGuard.tenantId(req);

    Map<String, Object> input = new LinkedHashMap<>();
    input.put("name", body.name());
    input.put("description", body.description() != null ? body.description() : "");
    input.put("category", body.category());
    input.put("pricePaise", body.pricePaise());
    input.put("isAvailable", body.isAvailable() != null ? body.isAvailable() : true);
    input.put("isVeg", body.isVeg() != null ? body.isVeg() : true);
    input.put("isInstant", body.isInstant() != null ? body.isInstant() : false);
    if (body.dailyStockLimit() != null) input.put("dailyStockLimit", body.dailyStockLimit());
    if (body.remainingStock() != null) input.put("remainingStock", body.remainingStock());
    if (body.lowStockThreshold() != null) input.put("lowStockThreshold", body.lowStockThreshold());
    input.put("imageUrl", body.imageUrl() != null ? body.imageUrl() : "");

    Map<String, Object> item = menuService.createItem(input, tenantId);
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "MENU_ITEM_CREATED", "menu_item", String.valueOf(item.get("id")),
        Map.of("name", item.get("name"), "category", item.get("category"), "pricePaise", item.get("pricePaise")),
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("item", item);
  }

  @PostMapping("/reset-stock")
  public Map<String, Object> resetStock(HttpServletRequest req) {
    StaffAuthPayload actor = authGuard.requireStaff(req, "OWNER", "MANAGER", "SUPER_ADMIN");
    String tenantId = AuthGuard.tenantId(req);
    int updatedCount = menuService.resetDailyStocks(tenantId);
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "MENU_STOCK_RESET", "menu_item", null,
        Map.of("updatedCount", updatedCount),
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("updatedCount", updatedCount);
  }

  @PatchMapping("/{id}")
  public Map<String, Object> updateItem(
      @PathVariable("id") String id,
      @RequestBody Map<String, Object> patch,
      HttpServletRequest req) {
    StaffAuthPayload actor = authGuard.requireStaff(req, "OWNER", "MANAGER", "SUPER_ADMIN");
    validateUuid(id);
    if (patch == null || patch.isEmpty()) {
      throw new AppException(400, "VALIDATION_ERROR", "At least one field is required");
    }
    if (patch.get("imageUrl") instanceof String url) {
      validateImageUrl(url);
    }
    if (patch.get("pricePaise") instanceof Number n && (n.intValue() <= 0 || n.intValue() > 1000000)) {
      throw new AppException(400, "VALIDATION_ERROR", "pricePaise must be between 1 and 1000000");
    }
    String tenantId = AuthGuard.tenantId(req);
    Map<String, Object> item = menuService.updateItem(id, patch, tenantId);
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "MENU_ITEM_UPDATED", "menu_item", id,
        Map.of("name", item.get("name"), "patch", patch),
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("item", item);
  }

  private void validateImageUrl(String url) {
    if (url != null && !url.isBlank() && !url.trim().matches("^(?i)(/|https?://).*")) {
      throw new AppException(400, "VALIDATION_ERROR", "Image URL must be a relative path or http(s) URL");
    }
  }

  private void validateUuid(String id) {
    try {
      UUID.fromString(id);
    } catch (Exception ex) {
      throw new AppException(400, "VALIDATION_ERROR", "Invalid UUID");
    }
  }
}
