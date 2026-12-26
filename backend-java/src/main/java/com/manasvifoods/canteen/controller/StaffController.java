package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.JwtService.StaffAuthPayload;
import com.manasvifoods.canteen.security.AuthGuard;
import com.manasvifoods.canteen.service.AuditService;
import com.manasvifoods.canteen.service.OrderFulfillmentService;
import com.manasvifoods.canteen.service.OrderService;
import com.manasvifoods.canteen.service.OrderService.OrderItemInput;
import com.manasvifoods.canteen.service.ReportingService;
import com.manasvifoods.canteen.service.StaffService;
import com.manasvifoods.canteen.service.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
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
@RequestMapping("/api/staff")
public class StaffController {

  public record CashItemReq(@NotNull String menuItemId, @NotNull @Min(1) @Max(20) Integer quantity) {}

  public record CashOrderReq(
      @Size(min = 1, max = 80) String studentName,
      String studentPhone,
      String pickupSlotId,
      @NotEmpty @Size(max = 30) @Valid List<CashItemReq> items) {}

  public record StatusUpdateReq(@NotBlank @Pattern(regexp = "^(PREPARING|READY|COLLECTED)$") String status) {}

  public record CollectReq(String orderId, String qrCode, Integer tokenNo, String tokenDate) {}

  public record ReprintReq(@Pattern(regexp = "^(ORDER|COLLECT)$") String couponType) {}

  public record CancelReq(@Size(max = 200) String reason) {}

  public record CreateSlotReq(
      @Pattern(regexp = "^\\d{4}-\\d{2}-\\d{2}$") String slotDate,
      @NotBlank @Size(min = 2, max = 60) String label,
      @NotBlank @Pattern(regexp = "^\\d{2}:\\d{2}$") String startTime,
      @NotBlank @Pattern(regexp = "^\\d{2}:\\d{2}$") String endTime,
      @NotNull @Min(1) @Max(500) Integer maxOrders) {}

  private final OrderService orderService;
  private final OrderFulfillmentService fulfillmentService;
  private final StaffService staffService;
  private final ReportingService reportingService;
  private final TenantService tenantService;
  private final AuditService auditService;
  private final AuthGuard authGuard;

  public StaffController(
      OrderService orderService,
      OrderFulfillmentService fulfillmentService,
      StaffService staffService,
      ReportingService reportingService,
      TenantService tenantService,
      AuditService auditService,
      AuthGuard authGuard) {
    this.orderService = orderService;
    this.fulfillmentService = fulfillmentService;
    this.staffService = staffService;
    this.reportingService = reportingService;
    this.tenantService = tenantService;
    this.auditService = auditService;
    this.authGuard = authGuard;
  }

  private StaffAuthPayload staff(HttpServletRequest req) {
    return authGuard.requireStaff(req, "STAFF", "MANAGER", "OWNER", "SUPER_ADMIN");
  }

  private StaffAuthPayload managerOrAbove(HttpServletRequest req) {
    return authGuard.requireStaff(req, "MANAGER", "OWNER", "SUPER_ADMIN");
  }

  @GetMapping("/queue")
  public Map<String, Object> queue(
      @RequestParam(value = "date", required = false) String date, HttpServletRequest req) {
    staff(req);
    return Map.of("orders", staffService.listStaffQueue(date, AuthGuard.tenantId(req)));
  }

  @PostMapping("/orders/cash")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> createCashOrder(
      @Valid @RequestBody CashOrderReq body, HttpServletRequest req) {
    StaffAuthPayload actor = staff(req);
    String tenantId = AuthGuard.tenantId(req);
    List<OrderItemInput> items = body.items().stream().map(i -> {
      validateUuid(i.menuItemId());
      return new OrderItemInput(i.menuItemId(), i.quantity());
    }).toList();
    if (body.pickupSlotId() != null && !body.pickupSlotId().isBlank()) {
      validateUuid(body.pickupSlotId());
    }
    Map<String, Object> order = fulfillmentService.createCashOrder(
        tenantId, body.studentName(), body.studentPhone(),
        (body.pickupSlotId() != null && !body.pickupSlotId().isBlank()) ? body.pickupSlotId() : null,
        items, actor.username(), null);
    Map<String, Object> cashAudit = new LinkedHashMap<>();
    cashAudit.put("tokenNo", order.get("tokenNo"));
    cashAudit.put("requiresCoupon", order.get("requiresCoupon"));
    cashAudit.put("totalPaise", order.get("totalPaise"));
    cashAudit.put("studentName", order.get("studentName"));
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "CASH_ORDER_CREATED", "order", String.valueOf(order.get("id")),
        cashAudit,
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("order", order);
  }

  @PatchMapping("/orders/{id}/status")
  public Map<String, Object> updateStatus(
      @PathVariable("id") String id,
      @Valid @RequestBody StatusUpdateReq body,
      HttpServletRequest req) {
    StaffAuthPayload actor = staff(req);
    validateUuid(id);
    String tenantId = AuthGuard.tenantId(req);
    Map<String, Object> order = staffService.updateOrderStatus(id, body.status(), tenantId);
    Map<String, Object> statusAudit = new LinkedHashMap<>();
    statusAudit.put("tokenNo", order.get("tokenNo"));
    statusAudit.put("status", order.get("status"));
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "COLLECTED".equals(body.status()) ? "ORDER_COLLECTED" : "ORDER_STATUS_CHANGED",
        "order", id, statusAudit,
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("order", order);
  }

  @PostMapping("/orders/{id}/cancel")
  public Map<String, Object> cancelOrder(
      @PathVariable("id") String id,
      @RequestBody(required = false) CancelReq body,
      HttpServletRequest req) {
    StaffAuthPayload actor = staff(req);
    validateUuid(id);
    String tenantId = AuthGuard.tenantId(req);
    String reason = body != null ? body.reason() : null;
    Map<String, Object> result = fulfillmentService.cancelOrRefundOrder(
        tenantId, id, "STAFF".equals(actor.role()) ? "STAFF" : "ADMIN", reason, null, false);
    if (!Boolean.TRUE.equals(result.get("alreadyCancelled"))) {
      @SuppressWarnings("unchecked")
      Map<String, Object> ord = (Map<String, Object>) result.get("order");
      Map<String, Object> details = new LinkedHashMap<>();
      details.put("tokenNo", ord.get("tokenNo"));
      details.put("refundStatus", ord.get("refundStatus"));
      details.put("refundAmountPaise", ord.get("refundAmountPaise"));
      if (ord.get("gatewayRefundId") != null) details.put("gatewayRefundId", ord.get("gatewayRefundId"));
      if (reason != null) details.put("reason", reason);
      auditService.record(
          tenantId, actor.sub(), actor.username(), actor.role(),
          "ORDER_REFUNDED_BY_STAFF", "order", id, details,
          req.getRemoteAddr(), AuthGuard.requestId(req));
    }
    return result;
  }

  @GetMapping("/verify")
  public Map<String, Object> verify(
      @RequestParam("q") String q, HttpServletRequest req) {
    staff(req);
    if (q == null || q.trim().isEmpty()) {
      throw new AppException(400, "VALIDATION_ERROR", "Query parameter q is required");
    }
    return Map.of("order", staffService.lookupForVerification(q, AuthGuard.tenantId(req)));
  }

  @PostMapping("/collect")
  public Map<String, Object> collect(
      @RequestBody CollectReq body, HttpServletRequest req) {
    StaffAuthPayload actor = staff(req);
    String tenantId = AuthGuard.tenantId(req);
    if (body == null || (isBlank(body.orderId()) && isBlank(body.qrCode()) && body.tokenNo() == null)) {
      throw new AppException(400, "VALIDATION_ERROR", "Provide orderId, qrCode, or tokenNo");
    }
    if (!isBlank(body.orderId())) validateUuid(body.orderId());
    Map<String, Object> order = staffService.collectOrder(
        body.orderId(), body.qrCode(), body.tokenNo(), body.tokenDate(), tenantId);
    String via = !isBlank(body.qrCode()) ? "QR" : (body.tokenNo() != null ? "TOKEN" : "ORDER_ID");
    Map<String, Object> collectAudit = new LinkedHashMap<>();
    collectAudit.put("tokenNo", order.get("tokenNo"));
    collectAudit.put("via", via);
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "ORDER_COLLECTED", "order", String.valueOf(order.get("id")),
        collectAudit,
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("order", order);
  }

  @PostMapping("/orders/{id}/reprint")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> reprint(
      @PathVariable("id") String id,
      @RequestBody(required = false) ReprintReq body,
      HttpServletRequest req) {
    StaffAuthPayload actor = staff(req);
    validateUuid(id);
    String tenantId = AuthGuard.tenantId(req);
    String couponType = body != null ? body.couponType() : null;
    List<Map<String, Object>> jobs = staffService.reprintOrderCoupons(id, couponType, tenantId);
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "ORDER_REPRINTED", "order", id,
        Map.of("couponType", couponType != null ? couponType : "BOTH", "jobCount", jobs.size()),
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("jobs", jobs);
  }

  @GetMapping("/print-jobs")
  public Map<String, Object> printJobs(
      @RequestParam(value = "status", required = false) String status, HttpServletRequest req) {
    staff(req);
    if (!isBlank(status) && !status.matches("^(PENDING|PRINTING|DONE|FAILED)$")) {
      throw new AppException(400, "VALIDATION_ERROR", "Invalid print job status");
    }
    return Map.of("jobs", staffService.listPrintJobs(status, AuthGuard.tenantId(req)));
  }

  @GetMapping("/print-agent-status")
  public Map<String, Object> printAgentStatus(HttpServletRequest req) {
    staff(req);
    List<Map<String, Object>> agents = tenantService.listPrintAgents(AuthGuard.tenantId(req));
    boolean anyOnline = agents.stream().anyMatch(a -> Boolean.TRUE.equals(a.get("online")));
    return Map.of("online", anyOnline, "agents", agents);
  }

  @PostMapping("/print-jobs/{id}/retry")
  public Map<String, Object> retryJob(@PathVariable("id") String id, HttpServletRequest req) {
    StaffAuthPayload actor = staff(req);
    validateUuid(id);
    String tenantId = AuthGuard.tenantId(req);
    Map<String, Object> job = staffService.retryPrintJob(id, tenantId);
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "PRINT_JOB_RETRIED", "print_job", id,
        Map.of("orderId", job.get("orderId"), "couponType", job.get("couponType")),
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("job", job);
  }

  @PostMapping("/slots")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> createSlot(
      @Valid @RequestBody CreateSlotReq body, HttpServletRequest req) {
    StaffAuthPayload actor = managerOrAbove(req);
    String tenantId = AuthGuard.tenantId(req);
    Map<String, Object> slot = orderService.createPickupSlot(
        body.slotDate(), body.label(), body.startTime(), body.endTime(), body.maxOrders(), tenantId);
    auditService.record(
        tenantId, actor.sub(), actor.username(), actor.role(),
        "PICKUP_SLOT_CREATED", "pickup_slot", String.valueOf(slot.get("id")),
        Map.of("label", slot.get("label"), "maxOrders", slot.get("maxOrders")),
        req.getRemoteAddr(), AuthGuard.requestId(req));
    return Map.of("slot", slot);
  }

  @GetMapping("/summary")
  public Map<String, Object> summary(
      @RequestParam(value = "date", required = false) String date, HttpServletRequest req) {
    staff(req);
    return Map.of("summary", reportingService.getDailySummary(date, AuthGuard.tenantId(req)));
  }

  @GetMapping("/reports")
  public Map<String, Object> reports(
      @RequestParam(value = "range", defaultValue = "daily") String range,
      @RequestParam(value = "date", required = false) String date,
      HttpServletRequest req) {
    managerOrAbove(req);
    return Map.of("report", reportingService.getSalesReport(AuthGuard.tenantId(req), range, date));
  }

  @GetMapping("/reports/export.csv")
  public ResponseEntity<String> exportCsv(
      @RequestParam(value = "range", defaultValue = "daily") String range,
      @RequestParam(value = "date", required = false) String date,
      HttpServletRequest req) {
    managerOrAbove(req);
    Map<String, Object> report = reportingService.getSalesReport(AuthGuard.tenantId(req), range, date);
    String csv = reportingService.exportSalesCsv(report);
    String filename = "manasvi-foods-" + report.get("range") + "-" + report.get("toDate") + ".csv";
    return ResponseEntity.ok()
        .contentType(MediaType.parseMediaType("text/csv; charset=utf-8"))
        .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + filename + "\"")
        .body(csv);
  }

  @GetMapping("/analytics")
  public Map<String, Object> analytics(HttpServletRequest req) {
    managerOrAbove(req);
    return Map.of("analytics", reportingService.getOwnerAnalytics(AuthGuard.tenantId(req)));
  }

  @GetMapping("/audit-logs")
  public Map<String, Object> auditLogs(
      @RequestParam(value = "action", required = false) String action,
      @RequestParam(value = "actor", required = false) String actor,
      @RequestParam(value = "limit", required = false) Integer limit,
      @RequestParam(value = "offset", required = false) Integer offset,
      HttpServletRequest req) {
    managerOrAbove(req);
    return auditService.listLogs(AuthGuard.tenantId(req), action, actor, limit, offset);
  }

  private boolean isBlank(String s) {
    return s == null || s.trim().isEmpty();
  }

  private void validateUuid(String id) {
    try {
      UUID.fromString(id);
    } catch (Exception ex) {
      throw new AppException(400, "VALIDATION_ERROR", "Invalid UUID");
    }
  }
}
