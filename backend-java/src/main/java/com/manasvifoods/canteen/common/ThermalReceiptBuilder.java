package com.manasvifoods.canteen.common;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.text.Normalizer;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class ThermalReceiptBuilder {

  private ThermalReceiptBuilder() {}

  public static String sanitizeThermalText(String text, String fallback) {
    if (text == null) {
      return fallback;
    }
    String normalized = Normalizer.normalize(text, Normalizer.Form.NFKD)
        .replaceAll("[\\u0300-\\u036f]", "")
        .replaceAll("[^\\u0020-\\u007e]", " ")
        .replaceAll("\\s+", " ")
        .trim();
    return normalized.isEmpty() ? fallback : normalized;
  }

  public static String buildPrintPayloadJson(
      ObjectMapper mapper,
      String canteenName,
      String gstNumber,
      String orderId,
      String couponType,
      String tokenDate,
      int tokenNo,
      String qrCode,
      String studentName,
      String pickupSlotLabel,
      List<Map<String, Object>> items,
      int subtotalPaise,
      int cgstPaise,
      int sgstPaise,
      int taxPaise,
      int gstRateBps,
      int totalPaise,
      String paidAt) {
    List<Map<String, Object>> thermalItems = new java.util.ArrayList<>();
    for (int i = 0; i < items.size(); i++) {
      Map<String, Object> item = items.get(i);
      Map<String, Object> row = new LinkedHashMap<>();
      row.put("name", sanitizeThermalText(String.valueOf(item.get("itemName")), "Menu Item " + (i + 1)));
      row.put("quantity", ((Number) item.get("quantity")).intValue());
      row.put("unitPricePaise", ((Number) item.get("unitPricePaise")).intValue());
      row.put("lineTotalPaise", ((Number) item.get("lineTotalPaise")).intValue());
      thermalItems.add(row);
    }

    Map<String, Object> payload = new LinkedHashMap<>();
    payload.put("canteenName", sanitizeThermalText(canteenName, "MANASVI FOODS"));
    payload.put("gstNumber", gstNumber != null && !gstNumber.isBlank() ? sanitizeThermalText(gstNumber, "") : "");
    payload.put("couponType", couponType);
    payload.put("copyLabel", "ORDER".equals(couponType) ? "KITCHEN COPY" : "STUDENT COPY");
    payload.put("orderId", orderId);
    payload.put("tokenDate", sanitizeThermalText(tokenDate, "1970-01-01"));
    payload.put("tokenNo", tokenNo);
    payload.put("qrCode", sanitizeThermalText(qrCode, orderId));
    payload.put("studentName", sanitizeThermalText(studentName, "Guest"));
    payload.put("pickupSlotLabel",
        pickupSlotLabel != null && !pickupSlotLabel.isBlank() ? sanitizeThermalText(pickupSlotLabel, null) : null);
    payload.put("items", thermalItems);
    payload.put("subtotalPaise", subtotalPaise);
    payload.put("cgstPaise", cgstPaise);
    payload.put("sgstPaise", sgstPaise);
    payload.put("taxPaise", taxPaise);
    payload.put("gstRateBps", gstRateBps);
    payload.put("totalPaise", totalPaise);
    payload.put("orderTime", paidAt);
    try {
      return mapper.writeValueAsString(payload);
    } catch (Exception ex) {
      throw new IllegalStateException("Failed to serialize thermal print payload", ex);
    }
  }
}
