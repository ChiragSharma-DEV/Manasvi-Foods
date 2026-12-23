package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.JwtService.StaffAuthPayload;
import com.manasvifoods.canteen.security.AuthGuard;
import com.manasvifoods.canteen.service.RealtimeBus;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.Set;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
public class SseController {

  private static final Set<String> STAFF_ROLES = Set.of("STAFF", "MANAGER", "OWNER", "SUPER_ADMIN");

  private final RealtimeBus realtimeBus;
  private final AuthGuard authGuard;

  public SseController(RealtimeBus realtimeBus, AuthGuard authGuard) {
    this.realtimeBus = realtimeBus;
    this.authGuard = authGuard;
  }

  @GetMapping(value = "/api/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
  public SseEmitter events(HttpServletRequest req) {
    String tenantId = AuthGuard.tenantId(req);
    StaffAuthPayload staff = authGuard.extractOptionalStaff(req);
    boolean isStaff = staff != null
        && tenantId.equals(staff.tenantId())
        && STAFF_ROLES.contains(staff.role());

    SseEmitter emitter = new SseEmitter(0L);
    try {
      emitter.send(SseEmitter.event().comment("connected"));
    } catch (IOException ignored) {
      emitter.complete();
      return emitter;
    }

    AutoCloseable sub = realtimeBus.subscribe(event -> {
      if (!tenantId.equals(event.tenantId())) {
        return;
      }
      if ("print_job.updated".equals(event.type()) && !isStaff) {
        return;
      }
      try {
        emitter.send(SseEmitter.event().data(event.toPayload(), MediaType.APPLICATION_JSON));
      } catch (Exception ex) {
        emitter.complete();
      }
    });

    Runnable cleanup = () -> {
      try {
        sub.close();
      } catch (Exception ignored) {
        // ignore
      }
    };
    emitter.onCompletion(cleanup);
    emitter.onTimeout(cleanup);
    emitter.onError(e -> cleanup.run());
    return emitter;
  }
}
