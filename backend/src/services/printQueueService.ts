import crypto from 'node:crypto';
import { DbClient } from '../db/client.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { AppError } from '../middleware/error.js';
import { realtimeBus } from '../utils/events.js';
import { nowIso } from '../utils/time.js';
import {
  buildPrintPayloadJson,
  fetchTenantOrderConfig,
  mapPrintJob,
  OrderDto,
  PrintJobDto,
  PrintJobRow,
} from './orderTypes.js';

export class PrintQueueService {
  constructor(private readonly db: DbClient) {}

  async reprintOrderCoupons(
    order: OrderDto,
    couponType?: 'ORDER' | 'COLLECT',
    tenantId = DEFAULT_TENANT_ID
  ): Promise<PrintJobDto[]> {
    if (!order.tokenNo || !order.tokenDate || !order.paidAt) {
      throw new AppError(400, 'ORDER_NOT_PAID', 'Cannot print coupons for an unpaid order');
    }
    if (order.status === 'CANCELLED') {
      throw new AppError(409, 'ORDER_CANCELLED', 'Cannot reprint coupons for a cancelled order');
    }

    const targets = couponType
      ? order.coupons.filter((c) => c.type === couponType)
      : order.coupons;

    if (targets.length === 0) {
      throw new AppError(404, 'COUPON_NOT_FOUND', 'No matching coupons found for this order');
    }

    const tenantCfg = await fetchTenantOrderConfig(this.db, tenantId);
    const now = nowIso();

    const rows = await this.db.withTenantTransaction(tenantId, async (tx) => {
      const createdJobIds: string[] = [];
      for (const coupon of targets) {
        const jobId = crypto.randomUUID();
        const payloadJson = buildPrintPayloadJson({
          canteenName: tenantCfg.name,
          gstNumber: tenantCfg.gstNumber,
          orderId: order.id,
          couponType: coupon.type,
          tokenDate: coupon.tokenDate,
          tokenNo: coupon.tokenNo,
          qrCode: coupon.qrCode,
          studentName: order.studentName,
          pickupSlotLabel: order.pickupSlotLabel,
          items: order.items,
          subtotalPaise: order.subtotalPaise,
          cgstPaise: order.cgstPaise,
          sgstPaise: order.sgstPaise,
          taxPaise: order.taxPaise,
          gstRateBps: order.gstRateBps,
          totalPaise: order.totalPaise,
          paidAt: order.paidAt!,
        });

        const nextRetryExpr = tx.dialect === 'postgres' ? 'NOW()' : '$8';
        await tx.execute(
          `INSERT INTO print_jobs (
             id, tenant_id, order_id, coupon_id, coupon_type, idempotency_key, payload_json,
             status, attempts, max_attempts, next_retry_at, created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', 0, 5, ${nextRetryExpr}, $8, $8)`,
          [jobId, tenantId, order.id, coupon.id, coupon.type, `reprint:${crypto.randomUUID()}`, payloadJson, now]
        );
        createdJobIds.push(jobId);
      }

      const placeholders = createdJobIds.map((_, i) => `$${i + 2}`).join(', ');
      const jobsRes = await tx.query<PrintJobRow>(
        `SELECT * FROM print_jobs WHERE tenant_id = $1 AND id IN (${placeholders})`,
        [tenantId, ...createdJobIds]
      );
      return jobsRes.rows;
    });
    realtimeBus.publish({ type: 'print_job.updated', tenantId, orderId: order.id, timestamp: now });
    return rows.map(mapPrintJob);
  }

  async listPrintJobs(
    status?: 'PENDING' | 'PRINTING' | 'DONE' | 'FAILED',
    tenantId = DEFAULT_TENANT_ID
  ): Promise<PrintJobDto[]> {
    const sql = status
      ? 'SELECT * FROM print_jobs WHERE tenant_id = $1 AND status = $2 ORDER BY created_at DESC LIMIT 100'
      : 'SELECT * FROM print_jobs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 100';
    const res = status
      ? await this.db.query<PrintJobRow>(sql, [tenantId, status])
      : await this.db.query<PrintJobRow>(sql, [tenantId]);
    return res.rows.map(mapPrintJob);
  }

  async retryPrintJob(jobId: string, tenantId = DEFAULT_TENANT_ID): Promise<PrintJobDto> {
    const now = nowIso();
    const nextRetryExpr = this.db.dialect === 'postgres' ? 'NOW()' : '$1';
    const res = await this.db.execute(
      `UPDATE print_jobs
       SET status = 'PENDING', attempts = 0, next_retry_at = ${nextRetryExpr}, last_error = NULL, updated_at = $1
       WHERE id = $2 AND tenant_id = $3 AND status IN ('FAILED', 'PENDING')`,
      [now, jobId, tenantId]
    );
    if (res.rowCount === 0) {
      throw new AppError(404, 'PRINT_JOB_NOT_FOUND', 'Print job not found or not retryable');
    }
    const jobRes = await this.db.query<PrintJobRow>(
      'SELECT * FROM print_jobs WHERE id = $1 AND tenant_id = $2',
      [jobId, tenantId]
    );
    realtimeBus.publish({ type: 'print_job.updated', tenantId, timestamp: now });
    return mapPrintJob(jobRes.rows[0]);
  }
}
