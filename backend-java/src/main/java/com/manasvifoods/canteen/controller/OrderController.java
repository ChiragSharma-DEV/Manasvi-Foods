package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.common.JwtService;
import com.manasvifoods.canteen.common.JwtService.StaffAuthPayload;
import com.manasvifoods.canteen.common.JwtService.StudentTokenPayload;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.security.AuthGuard;
import com.manasvifoods.canteen.service.AuditService;
import com.manasvifoods.canteen.service.OrderFulfillmentService;
import com.manasvifoods.canteen.service.OrderService;
import com.manasvifoods.canteen.service.OrderService.OrderItemInput;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/orders")
public class OrderController {

  public record OrderItemRequest(
      @NotNull String menuItemId,
      @NotNull @Min(1) @Max(20) Integer quantity) {}

  public record CreateOrderRequest(
      @Size(min = 1, max = 80) String studentName,
      String studentPhone,
      String pickupSlotId,
      @NotEmpty @Size(max = 30) @Valid List<OrderItemRequest> items) {}

  public record CancelOrderRequest(@Size(max = 200) String reason) {}

  private final OrderService orderService;
  private final OrderFulfillmentService fulfillmentService;
  private final AuditService auditService;
  private final AuthGuard authGuard;
  private final JwtService jwtService;
  private final AppProperties props;

  public OrderController(
      OrderService orderService,
      OrderFulfillmentService fulfillmentService,
      AuditService auditService,
      AuthGuard authGuard,
      JwtService jwtService,
      AppProperties props) {
    this.orderService = orderService;
    this.fulfillmentService = fulfillmentService;
    this.auditService = auditService;
    this.authGuard = authGuard;
    this.jwtService = jwtService;
    this.props = props;
  }

  @GetMapping("/estimate")
  public Map<String, Object> estimate(HttpServletRequest req) {
    return orderService.getQueueEstimate(AuthGuard.tenantId(req));
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> create(
      @Valid @RequestBody CreateOrderRequest body,
      HttpServletRequest req,
      HttpServletResponse res) {
    String tenantId = AuthGuard.tenantId(req);
    String studentName = (body.studentName() != null && !body.studentName().trim().isEmpty())
        ? body.studentName().trim() : "Student";
    if (body.studentPhone() != null && !body.studentPhone().isBlank()
        && !body.studentPhone().trim().matches("^[0-9+\\-\\s]{7,16}$")) {
      throw new AppException(400, "VALIDATION_ERROR", "Invalid phone format");
    }
    if (body.pickupSlotId() != null && !body.pickupSlotId().isBlank()) {
      validateUuid(body.pickupSlotId());
    }
    List<OrderItemInput> items = body.items().stream().map(i -> {
      validateUuid(i.menuItemId());
      return new OrderItemInput(i.menuItemId(), i.quantity());
    }).toList();

    StudentTokenPayload student = authGuard.extractOptionalStudent(req, true);
    StudentTokenPayload validStudent = (student != null && tenantId.equals(student.tenantId())) ? student : null;
    String phone = (body.studentPhone() != null && !body.studentPhone().isBlank())
        ? body.studentPhone() : (validStudent != null ? validStudent.phone() : null);

    Map<String, Object> order = orderService.createOrder(
        tenantId,
        validStudent != null ? validStudent.sub() : null,
        studentName,
        phone,
        (body.pickupSlotId() != null && !body.pickupSlotId().isBlank()) ? body.pickupSlotId() : null,
        items);

    String orderId = String.valueOf(order.get("id"));
    String orderAccessToken = jwtService.signOrderAccessToken(orderId, tenantId);
    boolean secure = props.isProduction();
    res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from("mf_order_access_" + orderId, orderAccessToken)
        .httpOnly(true).sameSite("Lax").secure(secure).path("/api/orders").maxAge(86400).build().toString());
    if (AuthGuard.getCookie(req, AuthGuard.CSRF_COOKIE_NAME) == null) {
      res.addHeader(HttpHeaders.SET_COOKIE,
          ResponseCookie.from(AuthGuard.CSRF_COOKIE_NAME, CryptoUtils.generateOpaqueToken(24))
              .httpOnly(false).sameSite("Lax").secure(secure).path("/").maxAge(86400).build().toString());
    }

    return Map.of("order", order, "orderAccessToken", orderAccessToken);
  }

  @GetMapping("/{id}")
  public Map<String, Object> getOrder(@PathVariable("id") String orderId, HttpServletRequest req) {
    validateUuid(orderId);
    String tenantId = AuthGuard.tenantId(req);

    StaffAuthPayload staff = authGuard.extractOptionalStaff(req);
    StaffAuthPayload validStaff = (staff != null && tenantId.equals(staff.tenantId())) ? staff : null;
    StudentTokenPayload student = authGuard.extractOptionalStudent(req, false);
    StudentTokenPayload validStudent = (student != null && tenantId.equals(student.tenantId())) ? student : null;

    String headerOrderToken = req.getHeader("X-Order-Token");
    String cookieOrderToken = AuthGuard.getCookie(req, "mf_order_access_" + orderId);
    String rawOrderToken = (headerOrderToken != null && !headerOrderToken.isBlank())
        ? headerOrderToken.trim() : cookieOrderToken;
    boolean hasOrderToken = rawOrderToken != null && jwtService.verifyOrderAccessToken(rawOrderToken, orderId, tenantId);

    if (validStaff == null && validStudent == null && !hasOrderToken) {
      throw new AppException(401, "UNAUTHORIZED", "Authentication or order access token required");
    }

    Map<String, Object> order = orderService.getOrderById(orderId, false, tenantId);
    if (validStaff == null && !hasOrderToken) {
      Object ownerId = order.get("studentId");
      if (validStudent == null || ownerId == null || !validStudent.sub().equals(ownerId)) {
        throw new AppException(403, "FORBIDDEN", "You can only view your own orders");
      }
    }
    return Map.of("order", order);
  }

  @PostMapping("/{id}/cancel")
  public Map<String, Object> cancel(
      @PathVariable("id") String orderId,
      @RequestBody(required = false) CancelOrderRequest body,
      HttpServletRequest req) {
    validateUuid(orderId);
    String tenantId = AuthGuard.tenantId(req);
    StudentTokenPayload student = authGuard.extractOptionalStudent(req, true);
    StudentTokenPayload validStudent = (student != null && tenantId.equals(student.tenantId())) ? student : null;

    String headerOrderToken = req.getHeader("X-Order-Token");
    boolean fromCookie = false;
    String rawOrderToken;
    if (headerOrderToken != null && !headerOrderToken.isBlank()) {
      rawOrderToken = headerOrderToken.trim();
    } else {
      rawOrderToken = AuthGuard.getCookie(req, "mf_order_access_" + orderId);
      fromCookie = rawOrderToken != null;
    }
    if (fromCookie) {
      authGuard.verifyCsrfIfStateChanging(req);
    }
    boolean hasOrderToken = rawOrderToken != null && jwtService.verifyOrderAccessToken(rawOrderToken, orderId, tenantId);

    String reason = body != null ? body.reason() : null;
    Map<String, Object> result = fulfillmentService.cancelOrRefundOrder(
        tenantId, orderId, "STUDENT", reason,
        validStudent != null ? validStudent.sub() : null, hasOrderToken);

    if (!Boolean.TRUE.equals(result.get("alreadyCancelled"))) {
      @SuppressWarnings("unchecked")
      Map<String, Object> ord = (Map<String, Object>) result.get("order");
      java.util.Map<String, Object> details = new java.util.LinkedHashMap<>();
      details.put("tokenNo", ord.get("tokenNo"));
      details.put("refundStatus", ord.get("refundStatus"));
      details.put("refundAmountPaise", ord.get("refundAmountPaise"));
      if (reason != null) details.put("reason", reason);
      auditService.record(
          tenantId,
          validStudent != null ? validStudent.sub() : null,
          validStudent != null ? validStudent.phone() : String.valueOf(ord.get("studentName")),
          "STUDENT",
          "ORDER_CANCELLED_BY_STUDENT",
          "order",
          orderId,
          details,
          req.getRemoteAddr(),
          AuthGuard.requestId(req));
    }
    return result;
  }

  @PostMapping("/{id}/handover")
  public Map<String, Object> handoverInstantOrder(
      @PathVariable("id") String orderId,
      HttpServletRequest req) {
    validateUuid(orderId);
    String tenantId = AuthGuard.tenantId(req);
    StudentTokenPayload student = authGuard.extractOptionalStudent(req, true);
    StudentTokenPayload validStudent = (student != null && tenantId.equals(student.tenantId())) ? student : null;

    String headerOrderToken = req.getHeader("X-Order-Token");
    boolean fromCookie = false;
    String rawOrderToken;
    if (headerOrderToken != null && !headerOrderToken.isBlank()) {
      rawOrderToken = headerOrderToken.trim();
    } else {
      rawOrderToken = AuthGuard.getCookie(req, "mf_order_access_" + orderId);
      fromCookie = rawOrderToken != null;
    }
    if (fromCookie) {
      authGuard.verifyCsrfIfStateChanging(req);
    }
    boolean hasOrderToken = rawOrderToken != null && jwtService.verifyOrderAccessToken(rawOrderToken, orderId, tenantId);

    Map<String, Object> order = fulfillmentService.handoverInstantOrder(
        tenantId, orderId, validStudent != null ? validStudent.sub() : null, hasOrderToken);

    auditService.record(
        tenantId,
        validStudent != null ? validStudent.sub() : null,
        validStudent != null ? validStudent.phone() : String.valueOf(order.get("studentName")),
        "STAFF_VIA_STUDENT_PHONE",
        "INSTANT_ORDER_HANDED_OVER",
        "order",
        orderId,
        Map.of("totalPaise", order.get("totalPaise"), "requiresCoupon", false),
        req.getRemoteAddr(),
        AuthGuard.requestId(req));
    return Map.of("order", order);
  }

  private void validateUuid(String id) {
    try {
      UUID.fromString(id);
    } catch (Exception ex) {
      throw new AppException(400, "VALIDATION_ERROR", "Invalid UUID");
    }
  }
}
