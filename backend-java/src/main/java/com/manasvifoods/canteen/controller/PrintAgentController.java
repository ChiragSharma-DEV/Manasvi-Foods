package com.manasvifoods.canteen.controller;

import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.db.DbClient;
import com.manasvifoods.canteen.db.DbDialect;
import com.manasvifoods.canteen.service.TenantService;
import com.manasvifoods.canteen.service.TenantService.PrintAgentAuth;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/print-agent")
public class PrintAgentController {

  private final DbClient db;
  private final TenantService tenantService;

  public PrintAgentController(DbClient db, TenantService tenantService) {
    this.db = db;
    this.tenantService = tenantService;
  }

  private PrintAgentAuth authAgent(HttpServletRequest req) {
    String key = req.getHeader("X-Print-Agent-Key");
    if (key == null || key.isBlank()) {
      throw new AppException(401, "MISSING_AGENT_KEY", "X-Print-Agent-Key header is required");
    }
    return tenantService.authenticatePrintAgent(key);
  }

  @PostMapping("/heartbeat")
  public Map<String, Object> heartbeat(
      @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    PrintAgentAuth agent = authAgent(req);
    String status = (body != null && body.get("status") instanceof String s && s.length() <= 32)
        ? s : "ONLINE";
    tenantService.recordPrintAgentHeartbeat(agent.agentId(), agent.tenantId(), status);

    // Recover stale PRINTING jobs (>60s) strictly within this agent's tenant
    db.withTenantTransaction(agent.tenantId(), jdbc -> {
      if (db.getDialect() == DbDialect.POSTGRES) {
        jdbc.update(
            "UPDATE print_jobs SET status = 'PENDING', updated_at = NOW() "
                + "WHERE tenant_id = ? AND status = 'PRINTING' AND updated_at < NOW() - INTERVAL '60 seconds'",
            agent.tenantId());
      } else {
        String cutoff = Instant.now().minusSeconds(60).toString();
        jdbc.update(
            "UPDATE print_jobs SET status = 'PENDING', updated_at = ? "
                + "WHERE tenant_id = ? AND status = 'PRINTING' AND updated_at < ?",
            Instant.now().toString(), agent.tenantId(), cutoff);
      }
      return null;
    });

    return Map.of("status", "ok", "tenantId", agent.tenantId(), "agentId", agent.agentId());
  }

  @PostMapping("/jobs/claim")
  public Map<String, Object> claimJob(HttpServletRequest req) {
    PrintAgentAuth agent = authAgent(req);
    tenantService.recordPrintAgentHeartbeat(agent.agentId(), agent.tenantId(), "ONLINE");

    Map<String, Object> job = db.withTenantTransaction(agent.tenantId(), jdbc -> {
      if (db.getDialect() == DbDialect.POSTGRES) {
        List<Map<String, Object>> sel = jdbc.queryForList(
            "SELECT id FROM print_jobs WHERE tenant_id = ? AND status = 'PENDING' AND next_retry_at <= NOW() "
                + "ORDER BY created_at ASC FOR UPDATE SKIP LOCKED LIMIT 1",
            agent.tenantId());
        if (sel.isEmpty()) return null;
        String id = (String) sel.get(0).get("id");
        jdbc.update("UPDATE print_jobs SET status = 'PRINTING', updated_at = NOW() WHERE id = ?", id);
        return jdbc.queryForMap("SELECT * FROM print_jobs WHERE id = ? AND tenant_id = ?", id, agent.tenantId());
      }

      String now = Instant.now().toString();
      List<Map<String, Object>> sel = jdbc.queryForList(
          "SELECT id FROM print_jobs WHERE tenant_id = ? AND status = 'PENDING' AND next_retry_at <= ? "
              + "ORDER BY created_at ASC LIMIT 1",
          agent.tenantId(), now);
      if (sel.isEmpty()) return null;
      String id = (String) sel.get(0).get("id");
      int upd = jdbc.update(
          "UPDATE print_jobs SET status = 'PRINTING', updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'PENDING'",
          now, id, agent.tenantId());
      if (upd == 0) return null;
      return jdbc.queryForMap("SELECT * FROM print_jobs WHERE id = ? AND tenant_id = ?", id, agent.tenantId());
    });

    Map<String, Object> res = new LinkedHashMap<>();
    res.put("job", job);
    return res;
  }

  @PostMapping("/jobs/{id}/done")
  public Map<String, Object> markDone(@PathVariable("id") String jobId, HttpServletRequest req) {
    PrintAgentAuth agent = authAgent(req);
    validateUuid(jobId);
    String now = Instant.now().toString();
    db.withTenantTransaction(agent.tenantId(), jdbc -> {
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT coupon_id FROM print_jobs WHERE id = ? AND tenant_id = ?", jobId, agent.tenantId());
      if (rows.isEmpty()) {
        throw new AppException(404, "PRINT_JOB_NOT_FOUND", "Print job not found for this tenant");
      }
      String couponId = (String) rows.get(0).get("coupon_id");
      int upd;
      if (db.getDialect() == DbDialect.POSTGRES) {
        upd = jdbc.update(
            "UPDATE print_jobs SET status = 'DONE', printed_at = NOW(), updated_at = NOW(), last_error = NULL "
                + "WHERE id = ? AND tenant_id = ? AND status = 'PRINTING'",
            jobId, agent.tenantId());
        if (upd == 0) throw new AppException(409, "INVALID_JOB_STATE", "Print job is not in PRINTING state");
        jdbc.update(
            "UPDATE coupons SET printed_at = COALESCE(printed_at, NOW()) WHERE id = ? AND tenant_id = ?",
            couponId, agent.tenantId());
      } else {
        upd = jdbc.update(
            "UPDATE print_jobs SET status = 'DONE', printed_at = ?, updated_at = ?, last_error = NULL "
                + "WHERE id = ? AND tenant_id = ? AND status = 'PRINTING'",
            now, now, jobId, agent.tenantId());
        if (upd == 0) throw new AppException(409, "INVALID_JOB_STATE", "Print job is not in PRINTING state");
        jdbc.update(
            "UPDATE coupons SET printed_at = COALESCE(printed_at, ?) WHERE id = ? AND tenant_id = ?",
            now, couponId, agent.tenantId());
      }
      return null;
    });
    return Map.of("status", "DONE");
  }

  @PostMapping("/jobs/{id}/fail")
  public Map<String, Object> markFailed(
      @PathVariable("id") String jobId,
      @RequestBody(required = false) Map<String, Object> body,
      HttpServletRequest req) {
    PrintAgentAuth agent = authAgent(req);
    validateUuid(jobId);
    String errMsg = (body != null && body.get("error") instanceof String s && !s.isBlank())
        ? s.substring(0, Math.min(500, s.length())) : "Printer error";
    String now = Instant.now().toString();

    String nextStatus = db.withTenantTransaction(agent.tenantId(), jdbc -> {
      List<Map<String, Object>> rows = jdbc.queryForList(
          "SELECT attempts, max_attempts, status FROM print_jobs WHERE id = ? AND tenant_id = ?",
          jobId, agent.tenantId());
      if (rows.isEmpty()) {
        throw new AppException(404, "PRINT_JOB_NOT_FOUND", "Print job not found");
      }
      Map<String, Object> job = rows.get(0);
      if (!"PRINTING".equals(job.get("status"))) {
        throw new AppException(409, "INVALID_JOB_STATE", "Print job is not in PRINTING state");
      }
      int attempts = ((Number) job.get("attempts")).intValue();
      int maxAttempts = ((Number) job.get("max_attempts")).intValue();
      int nextAttempts = attempts + 1;
      if (nextAttempts >= maxAttempts) {
        if (db.getDialect() == DbDialect.POSTGRES) {
          jdbc.update(
              "UPDATE print_jobs SET status = 'FAILED', attempts = ?, last_error = ?, updated_at = NOW() "
                  + "WHERE id = ? AND tenant_id = ?",
              nextAttempts, errMsg, jobId, agent.tenantId());
        } else {
          jdbc.update(
              "UPDATE print_jobs SET status = 'FAILED', attempts = ?, last_error = ?, updated_at = ? "
                  + "WHERE id = ? AND tenant_id = ?",
              nextAttempts, errMsg, now, jobId, agent.tenantId());
        }
        return "FAILED";
      }

      long delayMs = 2000L * (1L << Math.min(attempts, 10));
      if (db.getDialect() == DbDialect.POSTGRES) {
        jdbc.update(
            "UPDATE print_jobs SET status = 'PENDING', attempts = ?, "
                + "next_retry_at = NOW() + (? * INTERVAL '1 millisecond'), last_error = ?, updated_at = NOW() "
                + "WHERE id = ? AND tenant_id = ?",
            nextAttempts, delayMs, errMsg, jobId, agent.tenantId());
      } else {
        String nextRetry = Instant.now().plusMillis(delayMs).toString();
        jdbc.update(
            "UPDATE print_jobs SET status = 'PENDING', attempts = ?, next_retry_at = ?, last_error = ?, updated_at = ? "
                + "WHERE id = ? AND tenant_id = ?",
            nextAttempts, nextRetry, errMsg, now, jobId, agent.tenantId());
      }
      return "PENDING";
    });
    return Map.of("status", nextStatus);
  }

  private void validateUuid(String id) {
    try {
      UUID.fromString(id);
    } catch (Exception ex) {
      throw new AppException(400, "VALIDATION_ERROR", "Invalid UUID");
    }
  }
}
