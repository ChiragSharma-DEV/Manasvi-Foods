package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.JwtService.StaffAuthPayload;
import com.manasvifoods.canteen.security.AuthGuard;
import com.manasvifoods.canteen.service.AuditService;
import com.manasvifoods.canteen.service.TenantService;
import com.manasvifoods.canteen.service.TenantService.TenantDto;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api")
public class TenantController {

  public record CreateTenantDto(
      @NotBlank @Pattern(regexp = "^[a-z0-9-]{3,40}$") String slug,
      @NotBlank @Size(min = 2, max = 100) String name,
      @Pattern(regexp = "^#[0-9a-fA-F]{6}$") String brandColor,
      @Size(max = 24) String gstNumber,
      @Min(0) @Max(2800) Integer gstRateBps,
      @NotBlank @Size(min = 3, max = 40) String ownerUsername,
      @NotBlank @Size(min = 8, max = 128) String ownerPassword) {}

  public record CreatePrintAgentDto(
      @NotBlank @Size(min = 2, max = 80) String name,
      Integer paperWidth) {}

  private final TenantService tenantService;
  private final AuthGuard authGuard;
  private final AuditService auditService;

  public TenantController(TenantService tenantService, AuthGuard authGuard, AuditService auditService) {
    this.tenantService = tenantService;
    this.authGuard = authGuard;
    this.auditService = auditService;
  }

  @GetMapping("/tenant/public")
  public Map<String, Object> publicTenant(HttpServletRequest req) {
    TenantDto t = AuthGuard.tenant(req);
    if (t == null) {
      throw new AppException(404, "TENANT_NOT_FOUND", "Tenant not found");
    }
    Map<String, Object> pub = new LinkedHashMap<>();
    pub.put("id", t.id());
    pub.put("slug", t.slug());
    pub.put("name", t.name());
    pub.put("logoUrl", t.logoUrl());
    pub.put("brandColor", t.brandColor());
    pub.put("gstNumber", t.gstNumber());
    pub.put("gstRateBps", t.gstRateBps());
    pub.put("openingHours", t.openingHours());
    pub.put("avgPrepMinutes", t.avgPrepMinutes());
    return Map.of("tenant", pub);
  }

  @GetMapping("/tenant/settings")
  public Map<String, Object> getSettings(HttpServletRequest req) {
    authGuard.requireStaff(req, "OWNER", "MANAGER", "SUPER_ADMIN");
    return Map.of("tenant", tenantService.getTenantById(AuthGuard.tenantId(req)));
  }

  @PatchMapping("/tenant/settings")
  public Map<String, Object> updateSettings(
      @RequestBody Map<String, Object> patch, HttpServletRequest req) {
    StaffAuthPayload actor = authGuard.requireStaff(req, "OWNER", "SUPER_ADMIN");
    if (patch.get("logoUrl") instanceof String url && !url.isBlank() && !url.trim().matches("^(?i)(/|https?://).*")) {
      throw new AppException(400, "VALIDATION_ERROR", "Logo URL must be a relative path or http(s) URL");
    }
    String tenantId = AuthGuard.tenantId(req);
    TenantDto updated = tenantService.updateTenantSettings(tenantId, patch);
    Map<String, Object> auditDetails = new LinkedHashMap<>(patch);
    if (auditDetails.containsKey("paymentKeys") && auditDetails.get("paymentKeys") != null) {
      auditDetails.put("paymentKeys", "[REDACTED]");
    }
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "TENANT_SETTINGS_UPDATED", "tenant", tenantId, auditDetails,
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("tenant", updated);
  }

  @GetMapping("/tenant/print-agents")
  public Map<String, Object> listPrintAgents(HttpServletRequest req) {
    authGuard.requireStaff(req, "OWNER", "MANAGER", "SUPER_ADMIN");
    return Map.of("agents", tenantService.listPrintAgents(AuthGuard.tenantId(req)));
  }

  @PostMapping("/tenant/print-agents")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> createPrintAgent(
      @Valid @RequestBody CreatePrintAgentDto body, HttpServletRequest req) {
    StaffAuthPayload actor = authGuard.requireStaff(req, "OWNER", "SUPER_ADMIN");
    int width = (body.paperWidth() != null && (body.paperWidth() == 58 || body.paperWidth() == 80))
        ? body.paperWidth() : 80;
    String tenantId = AuthGuard.tenantId(req);
    Map<String, Object> created = tenantService.createPrintAgent(tenantId, body.name(), width);
    @SuppressWarnings("unchecked")
    Map<String, Object> agent = (Map<String, Object>) created.get("agent");
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "PRINT_AGENT_CREATED", "print_agent", String.valueOf(agent.get("id")),
        Map.of("name", agent.get("name"), "keyPrefix", agent.get("keyPrefix")),
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return created;
  }

  @GetMapping("/platform/tenants")
  public Map<String, Object> listPlatformTenants(HttpServletRequest req) {
    authGuard.requireStaff(req, "SUPER_ADMIN");
    return Map.of("tenants", tenantService.listTenants());
  }

  @PostMapping("/platform/tenants")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> createPlatformTenant(
      @Valid @RequestBody CreateTenantDto body, HttpServletRequest req) {
    StaffAuthPayload actor = authGuard.requireStaff(req, "SUPER_ADMIN");
    Map<String, Object> created = tenantService.createTenant(
        body.slug(), body.name(), body.brandColor(), body.gstNumber(),
        body.gstRateBps(), body.ownerUsername(), body.ownerPassword());
    TenantDto tenant = (TenantDto) created.get("tenant");
    auditService.record(
        tenant.id(), actor.sub(), actor.username(), "SUPER_ADMIN",
        "TENANT_CREATED", "tenant", tenant.id(),
        Map.of("slug", tenant.slug(), "name", tenant.name()),
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return created;
  }
}
