package com.manasvifoods.canteen.service;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;
import org.springframework.stereotype.Component;

@Component
public class RealtimeBus {

  public record OrderUpdateEvent(
      String type,
      String tenantId,
      String orderId,
      String status,
      Integer tokenNo,
      String timestamp) {

    public Map<String, Object> toPayload() {
      Map<String, Object> m = new LinkedHashMap<>();
      m.put("type", type);
      m.put("tenantId", tenantId);
      if (orderId != null) m.put("orderId", orderId);
      if (status != null) m.put("status", status);
      if (tokenNo != null) m.put("tokenNo", tokenNo);
      m.put("timestamp", timestamp);
      return m;
    }
  }

  private final List<Consumer<OrderUpdateEvent>> listeners = new CopyOnWriteArrayList<>();

  public AutoCloseable subscribe(Consumer<OrderUpdateEvent> listener) {
    listeners.add(listener);
    return () -> listeners.remove(listener);
  }

  public void publish(String type, String tenantId, String orderId, String status, Integer tokenNo) {
    OrderUpdateEvent ev = new OrderUpdateEvent(
        type, tenantId, orderId, status, tokenNo, Instant.now().toString());
    for (Consumer<OrderUpdateEvent> listener : listeners) {
      try {
        listener.accept(ev);
      } catch (Exception ignored) {
        // Closed emitter cleanup handled by subscriber
      }
    }
  }

  public void publishMenuUpdated(String tenantId) {
    publish("menu.updated", tenantId, null, null, null);
  }

  public void publishPrintJobUpdated(String tenantId, String orderId) {
    publish("print_job.updated", tenantId, orderId, null, null);
  }
}
