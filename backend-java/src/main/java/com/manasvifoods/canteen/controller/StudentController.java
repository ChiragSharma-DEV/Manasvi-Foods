package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.common.CryptoUtils;
import com.manasvifoods.canteen.common.JwtService.StudentTokenPayload;
import com.manasvifoods.canteen.config.AppProperties;
import com.manasvifoods.canteen.security.AuthGuard;
import com.manasvifoods.canteen.service.OrderService;
import com.manasvifoods.canteen.service.StudentService;
import com.manasvifoods.canteen.service.TenantService.TenantDto;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/student")
public class StudentController {

  public record OtpRequestDto(@NotBlank @Size(min = 10, max = 16) String phone) {}

  public record OtpVerifyDto(
      @NotBlank @Size(min = 10, max = 16) String phone,
      @NotBlank @Pattern(regexp = "^\\d{6}$", message = "OTP must be 6 digits") String otp,
      @Size(min = 1, max = 80) String name) {}

  private final StudentService studentService;
  private final OrderService orderService;
  private final AuthGuard authGuard;
  private final AppProperties props;

  public StudentController(
      StudentService studentService, OrderService orderService, AuthGuard authGuard, AppProperties props) {
    this.studentService = studentService;
    this.orderService = orderService;
    this.authGuard = authGuard;
    this.props = props;
  }

  @PostMapping("/otp/request")
  public Map<String, Object> requestOtp(
      @Valid @RequestBody OtpRequestDto body, HttpServletRequest req) {
    TenantDto tenant = AuthGuard.tenant(req);
    return studentService.requestOtp(
        body.phone(), AuthGuard.tenantId(req), tenant != null ? tenant.name() : props.getCanteenName());
  }

  @PostMapping("/otp/verify")
  public Map<String, Object> verifyOtp(
      @Valid @RequestBody OtpVerifyDto body,
      HttpServletRequest req,
      HttpServletResponse res) {
    Map<String, Object> result = studentService.verifyOtp(
        body.phone(), body.otp(), body.name(), AuthGuard.tenantId(req));
    String token = (String) result.get("token");
    boolean secure = props.isProduction();
    long ttlSec = 30L * 86400L;
    res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(AuthGuard.STUDENT_COOKIE_NAME, token)
        .httpOnly(true).sameSite("Lax").secure(secure).path("/api").maxAge(ttlSec).build().toString());
    if (AuthGuard.getCookie(req, AuthGuard.CSRF_COOKIE_NAME) == null) {
      res.addHeader(HttpHeaders.SET_COOKIE,
          ResponseCookie.from(AuthGuard.CSRF_COOKIE_NAME, CryptoUtils.generateOpaqueToken(24))
              .httpOnly(false).sameSite("Lax").secure(secure).path("/").maxAge(ttlSec).build().toString());
    }
    return result;
  }

  @GetMapping("/me")
  public Map<String, Object> me(HttpServletRequest req) {
    String tenantId = AuthGuard.tenantId(req);
    StudentTokenPayload student = authGuard.extractOptionalStudent(req, false);
    if (student == null || !tenantId.equals(student.tenantId())) {
      throw new AppException(401, "UNAUTHORIZED", "Student sign-in required");
    }
    return Map.of("student", Map.of(
        "id", student.sub(),
        "tenantId", student.tenantId(),
        "phone", student.phone(),
        "name", student.name()));
  }

  @GetMapping("/orders")
  public Map<String, Object> orders(HttpServletRequest req) {
    String tenantId = AuthGuard.tenantId(req);
    StudentTokenPayload student = authGuard.extractOptionalStudent(req, false);
    if (student == null || !tenantId.equals(student.tenantId())) {
      throw new AppException(401, "UNAUTHORIZED", "Student sign-in required");
    }
    return Map.of("orders", orderService.listStudentOrders(student.sub(), tenantId));
  }

  @PostMapping("/logout")
  public Map<String, Object> logout(HttpServletRequest req, HttpServletResponse res) {
    if (AuthGuard.getCookie(req, AuthGuard.STUDENT_COOKIE_NAME) != null) {
      authGuard.verifyCsrfIfStateChanging(req);
    }
    res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(AuthGuard.STUDENT_COOKIE_NAME, "")
        .httpOnly(true).sameSite("Lax").secure(props.isProduction()).path("/api").maxAge(0).build().toString());
    return Map.of("status", "ok");
  }
}
