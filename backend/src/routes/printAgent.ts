import { Router } from 'express';
import { z } from 'zod';
import { DbClient } from '../db/client.js';
import { AppError } from '../middleware/error.js';
import { TenantService } from '../services/tenantService.js';
import { nowIso } from '../utils/time.js';

export function createPrintAgentRouter(db: DbClient, tenantService: TenantService): Router {
  const router = Router();

  const authAgent = async (req: import('express').Request) => {
    const key = req.headers['x-print-agent-key'];
    if (typeof key !== 'string' || !key.trim()) {
      throw new AppError(401, 'MISSING_AGENT_KEY', 'X-Print-Agent-Key header is required');
    }
    return tenantService.authenticatePrintAgent(key);
  };

  router.post('/heartbeat', async (req, res, next) => {
    try {
      const agent = await authAgent(req);
      const status = z.object({ status: z.string().max(32).optional() }).parse(req.body ?? {});
      await tenantService.recordPrintAgentHeartbeat(agent.agentId, agent.tenantId, status.status ?? 'ONLINE');

      // Recover stale PRINTING jobs strictly within this agent's tenant (>60s old)
      await db.withTenantTransaction(agent.tenantId, async (tx) => {
        if (tx.dialect === 'postgres') {
          await tx.execute(
            `UPDATE print_jobs
             SET status = 'PENDING', updated_at = NOW()
             WHERE tenant_id = $1 AND status = 'PRINTING' AND updated_at < NOW() - INTERVAL '60 seconds'`,
            [agent.tenantId]
          );
        } else {
          const cutoff = new Date(Date.now() - 60_000).toISOString();
          await tx.execute(
            `UPDATE print_jobs
             SET status = 'PENDING', updated_at = $1
             WHERE tenant_id = $2 AND status = 'PRINTING' AND updated_at < $3`,
            [nowIso(), agent.tenantId, cutoff]
          );
        }
      });

      res.json({ status: 'ok', tenantId: agent.tenantId, agentId: agent.agentId });
    } catch (err) {
      next(err);
    }
  });

  router.post('/jobs/claim', async (req, res, next) => {
    try {
      const agent = await authAgent(req);
      await tenantService.recordPrintAgentHeartbeat(agent.agentId, agent.tenantId, 'ONLINE');

      const job = await db.withTenantTransaction(agent.tenantId, async (tx) => {
        if (tx.dialect === 'postgres') {
          const sel = await tx.query<{
            id: string;
            order_id: string;
            coupon_id: string;
            coupon_type: 'ORDER' | 'COLLECT';
            payload_json: string;
            attempts: number;
            max_attempts: number;
          }>(
            `SELECT id, order_id, coupon_id, coupon_type, payload_json, attempts, max_attempts
             FROM print_jobs
             WHERE tenant_id = $1 AND status = 'PENDING' AND next_retry_at <= NOW()
             ORDER BY created_at ASC
             FOR UPDATE SKIP LOCKED
             LIMIT 1`,
            [agent.tenantId]
          );
          if (sel.rowCount === 0) return null;
          const upd = await tx.query(
            `UPDATE print_jobs SET status = 'PRINTING', updated_at = NOW() WHERE id = $1 RETURNING *`,
            [sel.rows[0].id]
          );
          return upd.rows[0];
        }

        const now = nowIso();
        const sel = await tx.query<{ id: string }>(
          `SELECT id FROM print_jobs
           WHERE tenant_id = $1 AND status = 'PENDING' AND next_retry_at <= $2
           ORDER BY created_at ASC LIMIT 1`,
          [agent.tenantId, now]
        );
        if (sel.rowCount === 0) return null;
        const upd = await tx.execute(
          `UPDATE print_jobs SET status = 'PRINTING', updated_at = $1 WHERE id = $2 AND tenant_id = $3 AND status = 'PENDING'`,
          [now, sel.rows[0].id, agent.tenantId]
        );
        if (upd.rowCount === 0) return null;
        const row = await tx.query('SELECT * FROM print_jobs WHERE id = $1 AND tenant_id = $2', [
          sel.rows[0].id,
          agent.tenantId,
        ]);
        return row.rows[0];
      });

      res.json({ job });
    } catch (err) {
      next(err);
    }
  });

  router.post('/jobs/:id/done', async (req, res, next) => {
    try {
      const agent = await authAgent(req);
      const jobId = z.string().uuid().parse(req.params.id);
      const now = nowIso();
      await db.withTenantTransaction(agent.tenantId, async (tx) => {
        const jobRes = await tx.query<{ coupon_id: string }>(
          'SELECT coupon_id FROM print_jobs WHERE id = $1 AND tenant_id = $2',
          [jobId, agent.tenantId]
        );
        if (jobRes.rowCount === 0) {
          throw new AppError(404, 'PRINT_JOB_NOT_FOUND', 'Print job not found for this tenant');
        }
        if (tx.dialect === 'postgres') {
          const upd = await tx.execute(
            `UPDATE print_jobs SET status = 'DONE', printed_at = NOW(), updated_at = NOW(), last_error = NULL
             WHERE id = $1 AND tenant_id = $2 AND status = 'PRINTING'`,
            [jobId, agent.tenantId]
          );
          if (upd.rowCount === 0) {
            throw new AppError(409, 'INVALID_JOB_STATE', 'Print job is not in PRINTING state');
          }
          await tx.execute(
            `UPDATE coupons SET printed_at = COALESCE(printed_at, NOW()) WHERE id = $1 AND tenant_id = $2`,
            [jobRes.rows[0].coupon_id, agent.tenantId]
          );
        } else {
          const upd = await tx.execute(
            `UPDATE print_jobs SET status = 'DONE', printed_at = $1, updated_at = $1, last_error = NULL
             WHERE id = $2 AND tenant_id = $3 AND status = 'PRINTING'`,
            [now, jobId, agent.tenantId]
          );
          if (upd.rowCount === 0) {
            throw new AppError(409, 'INVALID_JOB_STATE', 'Print job is not in PRINTING state');
          }
          await tx.execute(
            `UPDATE coupons SET printed_at = COALESCE(printed_at, $1) WHERE id = $2 AND tenant_id = $3`,
            [now, jobRes.rows[0].coupon_id, agent.tenantId]
          );
        }
      });
      res.json({ status: 'DONE' });
    } catch (err) {
      next(err);
    }
  });

  router.post('/jobs/:id/fail', async (req, res, next) => {
    try {
      const agent = await authAgent(req);
      const jobId = z.string().uuid().parse(req.params.id);
      const body = z.object({ error: z.string().max(500).default('Printer error') }).parse(req.body ?? {});
      const now = nowIso();

      const nextStatus = await db.withTenantTransaction(agent.tenantId, async (tx) => {
        const jobRes = await tx.query<{ attempts: number; max_attempts: number; status: string }>(
          'SELECT attempts, max_attempts, status FROM print_jobs WHERE id = $1 AND tenant_id = $2',
          [jobId, agent.tenantId]
        );
        if (jobRes.rowCount === 0) {
          throw new AppError(404, 'PRINT_JOB_NOT_FOUND', 'Print job not found');
        }
        const job = jobRes.rows[0];
        if (job.status !== 'PRINTING') {
          throw new AppError(409, 'INVALID_JOB_STATE', 'Print job is not in PRINTING state');
        }
        const nextAttempts = Number(job.attempts) + 1;
        if (nextAttempts >= Number(job.max_attempts)) {
          if (tx.dialect === 'postgres') {
            await tx.execute(
              `UPDATE print_jobs SET status = 'FAILED', attempts = $1, last_error = $2, updated_at = NOW() WHERE id = $3 AND tenant_id = $4`,
              [nextAttempts, body.error, jobId, agent.tenantId]
            );
          } else {
            await tx.execute(
              `UPDATE print_jobs SET status = 'FAILED', attempts = $1, last_error = $2, updated_at = $3 WHERE id = $4 AND tenant_id = $5`,
              [nextAttempts, body.error, now, jobId, agent.tenantId]
            );
          }
          return 'FAILED';
        }

        const delayMs = 2000 * Math.pow(2, Number(job.attempts));
        if (tx.dialect === 'postgres') {
          await tx.execute(
            `UPDATE print_jobs
             SET status = 'PENDING', attempts = $1, next_retry_at = NOW() + ($2 * INTERVAL '1 millisecond'), last_error = $3, updated_at = NOW()
             WHERE id = $4 AND tenant_id = $5`,
            [nextAttempts, delayMs, body.error, jobId, agent.tenantId]
          );
        } else {
          const nextRetry = new Date(Date.now() + delayMs).toISOString();
          await tx.execute(
            `UPDATE print_jobs SET status = 'PENDING', attempts = $1, next_retry_at = $2, last_error = $3, updated_at = $4 WHERE id = $5 AND tenant_id = $6`,
            [nextAttempts, nextRetry, body.error, now, jobId, agent.tenantId]
          );
        }
        return 'PENDING';
      });

      res.json({ status: nextStatus });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
