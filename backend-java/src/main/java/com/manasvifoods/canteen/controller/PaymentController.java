package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.service.OrderFulfillmentService;
import com.manasvifoods.canteen.service.PaymentAdapter;
import com.manasvifoods.canteen.service.PaymentAdapter.WebhookEvent;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/payments")
public class PaymentController {

  public record ConfirmPaymentRequest(
      @NotBlank @Size(min = 3, max = 128) String gatewayOrderId,
      @NotBlank @Size(min = 3, max = 128) String gatewayPaymentId,
      @NotBlank @Size(min = 6, max = 256) String signature) {}

  public record MockPayRequest(@NotBlank @Size(min = 3, max = 128) String gatewayOrderId) {}

  private final OrderFulfillmentService fulfillmentService;
  private final PaymentAdapter paymentAdapter;
  private final AppProperties props;

  public PaymentController(
      OrderFulfillmentService fulfillmentService,
      PaymentAdapter paymentAdapter,
      AppProperties props) {
    this.fulfillmentService = fulfillmentService;
    this.paymentAdapter = paymentAdapter;
    this.props = props;
  }

  @PostMapping("/confirm")
  public Map<String, Object> confirm(@Valid @RequestBody ConfirmPaymentRequest body) {
    boolean valid = paymentAdapter.verifyClientPayment(
        body.gatewayOrderId().trim(), body.gatewayPaymentId().trim(), body.signature().trim());
    if (!valid) {
      throw new AppException(400, "INVALID_SIGNATURE", "Payment signature verification failed");
    }
    return fulfillmentService.confirmPayment(
        null, body.gatewayOrderId().trim(), body.gatewayPaymentId().trim(), null, null, null);
  }

  @PostMapping("/mock-complete")
  public Map<String, Object> mockComplete(@Valid @RequestBody MockPayRequest body) {
    if (props.isProduction()) {
      throw new AppException(404, "NOT_FOUND", "Endpoint disabled in production");
    }
    if (!paymentAdapter.isMock()) {
      throw new AppException(403, "MOCK_DISABLED", "Mock payment endpoint is disabled in live payment mode");
    }
    String gwOrderId = body.gatewayOrderId().trim();
    String gwPaymentId = "pay_mock_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
    String sig = paymentAdapter.signMockCheckout(gwOrderId, gwPaymentId);
    if (!paymentAdapter.verifyClientPayment(gwOrderId, gwPaymentId, sig)) {
      throw new AppException(400, "INVALID_SIGNATURE", "Mock signature failed");
    }
    Map<String, Object> result = fulfillmentService.confirmPayment(
        null, gwOrderId, gwPaymentId, null, null, null);
    Map<String, Object> out = new LinkedHashMap<>(result);
    out.put("gatewayPaymentId", gwPaymentId);
    return out;
  }

  @PostMapping(value = "/webhook", consumes = MediaType.ALL_VALUE)
  public Map<String, Object> webhook(
      @RequestBody byte[] rawBody,
      @RequestHeader(value = "X-Razorpay-Signature", required = false) String signature) {
    if (signature == null || signature.isBlank() || !paymentAdapter.verifyWebhookSignature(rawBody, signature)) {
      throw new AppException(401, "INVALID_WEBHOOK_SIGNATURE", "Webhook signature verification failed");
    }

    WebhookEvent event = paymentAdapter.parseWebhookEvent(rawBody);
    if ("CAPTURED".equals(event.status())) {
      Map<String, Object> result = fulfillmentService.confirmPayment(
          null, event.gatewayOrderId(), event.gatewayPaymentId(),
          event.amountPaise(), event.rawPayload(), null);
      @SuppressWarnings("unchecked")
      Map<String, Object> order = (Map<String, Object>) result.get("order");
      Map<String, Object> out = new LinkedHashMap<>();
      out.put("status", "ok");
      out.put("alreadyConfirmed", result.get("alreadyConfirmed"));
      out.put("orderId", order.get("id"));
      out.put("tokenNo", order.get("tokenNo"));
      return out;
    }

    if ("FAILED".equals(event.status()) && !event.gatewayOrderId().isBlank()) {
      fulfillmentService.markPaymentFailed(event.gatewayOrderId(), event.rawPayload());
    }

    return Map.of("status", "ignored", "event", event.event());
  }
}
