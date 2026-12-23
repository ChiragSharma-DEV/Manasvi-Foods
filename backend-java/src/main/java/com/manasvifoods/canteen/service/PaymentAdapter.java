package com.manasvifoods.canteen.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.config.AppProperties;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

public interface PaymentAdapter {

  record GatewayOrder(String provider, String gatewayOrderId, int amountPaise, String currency, String keyId) {}

  record WebhookEvent(String event, String gatewayOrderId, String gatewayPaymentId, int amountPaise, String status, String rawPayload) {}

  record RefundResult(String refundId, int amountPaise, String status) {}

  String providerName();
  boolean isMock();
  GatewayOrder createOrder(String orderId, int amountPaise, String currency, String receipt);
  boolean verifyClientPayment(String gatewayOrderId, String gatewayPaymentId, String signature);
  boolean verifyWebhookSignature(byte[] rawBody, String signature);
  WebhookEvent parseWebhookEvent(byte[] rawBody);
  RefundResult refundPayment(String gatewayPaymentId, int amountPaise, String reason);
  default String signMockCheckout(String gatewayOrderId, String gatewayPaymentId) {
    throw new UnsupportedOperationException("Mock checkout signing is only available in mock mode");
  }
}

@Component
class ConfiguredPaymentAdapter implements PaymentAdapter {

  private final AppProperties props;
  private final ObjectMapper mapper;
  private final RestClient restClient = RestClient.create();

  ConfiguredPaymentAdapter(AppProperties props, ObjectMapper mapper) {
    this.props = props;
    this.mapper = mapper;
  }

  @Override
  public String providerName() {
    return isMock() ? "MOCK" : "RAZORPAY";
  }

  @Override
  public boolean isMock() {
    return !"razorpay".equalsIgnoreCase(props.getPaymentProvider());
  }

  public String signMockCheckout(String gatewayOrderId, String gatewayPaymentId) {
    return CryptoUtils.hmacSha256Hex("mock-payment-secret", gatewayOrderId + "|" + gatewayPaymentId);
  }

  @Override
  public GatewayOrder createOrder(String orderId, int amountPaise, String currency, String receipt) {
    if (isMock()) {
      String gwId = "order_mock_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
      return new GatewayOrder("MOCK", gwId, amountPaise, currency, null);
    }
    String basic = Base64.getEncoder().encodeToString(
        (props.getRazorpayKeyId() + ":" + props.getRazorpayKeySecret()).getBytes(StandardCharsets.UTF_8));
    @SuppressWarnings("unchecked")
    Map<String, Object> res = restClient.post()
        .uri("https://api.razorpay.com/v1/orders")
        .header("Authorization", "Basic " + basic)
        .contentType(MediaType.APPLICATION_JSON)
        .body(Map.of(
            "amount", amountPaise,
            "currency", currency,
            "receipt", receipt.substring(0, Math.min(40, receipt.length())),
            "notes", Map.of("internalOrderId", orderId)))
        .retrieve()
        .body(Map.class);
    return new GatewayOrder(
        "RAZORPAY",
        String.valueOf(res.get("id")),
        ((Number) res.get("amount")).intValue(),
        String.valueOf(res.get("currency")),
        props.getRazorpayKeyId());
  }

  @Override
  public boolean verifyClientPayment(String gatewayOrderId, String gatewayPaymentId, String signature) {
    String secret = isMock() ? "mock-payment-secret" : props.getRazorpayKeySecret();
    String expected = CryptoUtils.hmacSha256Hex(secret, gatewayOrderId + "|" + gatewayPaymentId);
    return CryptoUtils.timingSafeEqual(expected, signature);
  }

  @Override
  public boolean verifyWebhookSignature(byte[] rawBody, String signature) {
    String secret = isMock() ? "mock-payment-secret" : props.getRazorpayWebhookSecret();
    if (secret == null || secret.isBlank()) {
      return false;
    }
    String expected = CryptoUtils.hmacSha256Hex(secret, new String(rawBody, StandardCharsets.UTF_8));
    return CryptoUtils.timingSafeEqual(expected, signature);
  }

  @Override
  public WebhookEvent parseWebhookEvent(byte[] rawBody) {
    try {
      String raw = new String(rawBody, StandardCharsets.UTF_8);
      JsonNode root = mapper.readTree(raw);
      String event = root.path("event").asText("unknown");
      JsonNode entity = root.path("payload").path("payment").path("entity");
      String gwPaymentId = entity.path("id").asText("");
      String gwOrderId = entity.path("order_id").asText("");
      int amount = entity.path("amount").asInt(0);
      if (gwPaymentId.isBlank() || gwOrderId.isBlank()) {
        return new WebhookEvent(event, "", "", 0, "IGNORED", raw);
      }
      if ("payment.captured".equals(event) || "order.paid".equals(event)) {
        return new WebhookEvent(event, gwOrderId, gwPaymentId, amount, "CAPTURED", raw);
      }
      if ("payment.failed".equals(event)) {
        return new WebhookEvent(event, gwOrderId, gwPaymentId, amount, "FAILED", raw);
      }
      return new WebhookEvent(event, gwOrderId, gwPaymentId, amount, "IGNORED", raw);
    } catch (Exception ex) {
      throw new IllegalArgumentException("Invalid webhook payload", ex);
    }
  }

  @Override
  public RefundResult refundPayment(String gatewayPaymentId, int amountPaise, String reason) {
    if (isMock()) {
      String refundId = "rfnd_mock_" + UUID.randomUUID().toString().replace("-", "").substring(0, 14);
      return new RefundResult(refundId, amountPaise, "PROCESSED");
    }
    String basic = Base64.getEncoder().encodeToString(
        (props.getRazorpayKeyId() + ":" + props.getRazorpayKeySecret()).getBytes(StandardCharsets.UTF_8));
    @SuppressWarnings("unchecked")
    Map<String, Object> res = restClient.post()
        .uri("https://api.razorpay.com/v1/payments/" + gatewayPaymentId + "/refund")
        .header("Authorization", "Basic " + basic)
        .contentType(MediaType.APPLICATION_JSON)
        .body(Map.of("amount", amountPaise, "notes", Map.of("reason", reason != null ? reason : "Cancelled")))
        .retrieve()
        .body(Map.class);
    return new RefundResult(
        String.valueOf(res.get("id")),
        ((Number) res.get("amount")).intValue(),
        String.valueOf(res.get("status")));
  }
}
