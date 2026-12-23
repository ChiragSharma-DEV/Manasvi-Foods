package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.security.AuthGuard;
import com.manasvifoods.canteen.service.OrderService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api")
public class DisplayController {

  private final OrderService orderService;

  public DisplayController(OrderService orderService) {
    this.orderService = orderService;
  }

  @GetMapping("/display")
  public Map<String, Object> display(
      @RequestParam(value = "date", required = false) String date, HttpServletRequest req) {
    if (date != null && !date.isBlank() && !date.matches("^\\d{4}-\\d{2}-\\d{2}$")) {
      throw new AppException(400, "VALIDATION_ERROR", "Invalid date format");
    }
    return orderService.getPublicDisplayBoard(date, AuthGuard.tenantId(req));
  }

  @GetMapping("/slots")
  public Map<String, Object> slots(
      @RequestParam(value = "date", required = false) String date, HttpServletRequest req) {
    if (date != null && !date.isBlank() && !date.matches("^\\d{4}-\\d{2}-\\d{2}$")) {
      throw new AppException(400, "VALIDATION_ERROR", "Invalid date format");
    }
    return Map.of("slots", orderService.listPickupSlots(date, AuthGuard.tenantId(req)));
  }
}
