import { Router } from 'express';
import { z } from 'zod';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { requireAuth } from '../middleware/auth.js';
import { TenantScopedRequest } from '../middleware/tenant.js';
import { AuditService } from '../services/auditService.js';
import { OrderService } from '../services/orderService.js';
import { TenantService } from '../services/tenantService.js';

const CashOrderSchema = z.object({
  studentName: z.string().trim().min(1).max(80).default('Walk-in Student'),
  studentPhone: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s]{7,16}$/, 'Invalid phone format')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  pickupSlotId: z.string().uuid().optional().nullable(),
  items: z
    .array(
      z.object({
        menuItemId: z.string().uuid(),
        quantity: z.number().int().min(1).max(20),
      })
    )
    .min(1, 'Cart cannot be empty')
    .max(30),
});

const StatusUpdateSchema = z.object({
  status: z.enum(['PREPARING', 'READY', 'COLLECTED']),
});

const CollectSchema = z
  .object({
    orderId: z.string().uuid().optional(),
    qrCode: z.string().trim().min(3).max(128).optional(),
    tokenNo: z.coerce.number().int().positive().optional(),
    tokenDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .refine((d) => Boolean(d.orderId || d.qrCode || d.tokenNo !== undefined), {
    message: 'Provide orderId, qrCode, or tokenNo',
  });

const ReprintSchema = z.object({
  couponType: z.enum(['ORDER', 'COLLECT']).optional(),
});

const CancelRefundSchema = z
  .object({
    reason: z.string().trim().max(200).optional(),
  })
  .optional();

const CreateSlotSchema = z.object({
  slotDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  label: z.string().trim().min(2).max(60),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/),
  maxOrders: z.number().int().min(1).max(500),
});

const AuditQuerySchema = z.object({
  action: z.string().trim().max(64).optional(),
  actor: z.string().trim().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const ReportQuerySchema = z.object({
  range: z.enum(['daily', 'weekly', 'monthly']).optional().default('daily'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

function csvEscape(val: string | number): string {
  let s = String(val);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

export function createStaffRouter(
  orderService: OrderService,
  auditService: AuditService,
  tenantService: TenantService
): Router {
  const router = Router();
  router.use(requireAuth(['STAFF', 'MANAGER', 'OWNER', 'SUPER_ADMIN']));

  const getTenantId = (req: TenantScopedRequest) =>
    req.tenant?.id ?? req.user?.tenantId ?? DEFAULT_TENANT_ID;

  router.get('/queue', async (req: TenantScopedRequest, res, next) => {
    try {
      const date = req.query.date ? z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.query.date) : undefined;
      const orders = await orderService.listStaffQueue(date, getTenantId(req));
      res.json({ orders });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/cash', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = getTenantId(req);
      const input = CashOrderSchema.parse(req.body);
      const order = await orderService.createCashOrder({
        ...input,
        tenantId,
        staffUsername: req.user?.username ?? 'staff',
      });
      await auditService.record({
        tenantId,
        actorUserId: req.user?.sub,
        actorUsername: req.user?.username ?? 'staff',
        actorRole: req.user?.role ?? 'STAFF',
        action: 'CASH_ORDER_CREATED',
        entityType: 'order',
        entityId: order.id,
        details: { tokenNo: order.tokenNo, totalPaise: order.totalPaise, studentName: order.studentName },
        ipAddress: req.ip,
        requestId: req.requestId,
      });
      res.status(201).json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/orders/:id/status', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = getTenantId(req);
      const orderId = z.string().uuid().parse(req.params.id);
      const { status } = StatusUpdateSchema.parse(req.body);
      const order = await orderService.updateOrderStatus(orderId, status, tenantId);
      await auditService.record({
        tenantId,
        actorUserId: req.user?.sub,
        actorUsername: req.user?.username ?? 'staff',
        actorRole: req.user?.role ?? 'STAFF',
        action: status === 'COLLECTED' ? 'ORDER_COLLECTED' : 'ORDER_STATUS_CHANGED',
        entityType: 'order',
        entityId: order.id,
        details: { tokenNo: order.tokenNo, status: order.status },
        ipAddress: req.ip,
        requestId: req.requestId,
      });
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/cancel', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = getTenantId(req);
      const orderId = z.string().uuid().parse(req.params.id);
      const body = CancelRefundSchema.parse(req.body);
      const result = await orderService.cancelOrRefundOrder({
        tenantId,
        orderId,
        actorType: req.user?.role === 'STAFF' ? 'STAFF' : 'ADMIN',
        reason: body?.reason,
      });
      if (!result.alreadyCancelled) {
        await auditService.record({
          tenantId,
          actorUserId: req.user?.sub,
          actorUsername: req.user?.username ?? 'staff',
          actorRole: req.user?.role ?? 'STAFF',
          action: 'ORDER_REFUNDED_BY_STAFF',
          entityType: 'order',
          entityId: result.order.id,
          details: {
            tokenNo: result.order.tokenNo,
            refundStatus: result.order.refundStatus,
            refundAmountPaise: result.order.refundAmountPaise,
            gatewayRefundId: result.order.gatewayRefundId,
            reason: body?.reason,
          },
          ipAddress: req.ip,
          requestId: req.requestId,
        });
      }
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/verify', async (req: TenantScopedRequest, res, next) => {
    try {
      const q = z.string().trim().min(1).max(128).parse(req.query.q);
      const order = await orderService.lookupForVerification(q, getTenantId(req));
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.post('/collect', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = getTenantId(req);
      const input = CollectSchema.parse(req.body);
      const order = await orderService.collectOrder({ ...input, tenantId });
      await auditService.record({
        tenantId,
        actorUserId: req.user?.sub,
        actorUsername: req.user?.username ?? 'staff',
        actorRole: req.user?.role ?? 'STAFF',
        action: 'ORDER_COLLECTED',
        entityType: 'order',
        entityId: order.id,
        details: { tokenNo: order.tokenNo, via: input.qrCode ? 'QR' : input.tokenNo ? 'TOKEN' : 'ORDER_ID' },
        ipAddress: req.ip,
        requestId: req.requestId,
      });
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/reprint', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = getTenantId(req);
      const orderId = z.string().uuid().parse(req.params.id);
      const { couponType } = ReprintSchema.parse(req.body ?? {});
      const jobs = await orderService.reprintOrderCoupons(orderId, couponType, tenantId);
      await auditService.record({
        tenantId,
        actorUserId: req.user?.sub,
        actorUsername: req.user?.username ?? 'staff',
        actorRole: req.user?.role ?? 'STAFF',
        action: 'ORDER_REPRINTED',
        entityType: 'order',
        entityId: orderId,
        details: { couponType: couponType ?? 'BOTH', jobCount: jobs.length },
        ipAddress: req.ip,
        requestId: req.requestId,
      });
      res.status(201).json({ jobs });
    } catch (err) {
      next(err);
    }
  });

  router.get('/print-jobs', async (req: TenantScopedRequest, res, next) => {
    try {
      const status = req.query.status
        ? z.enum(['PENDING', 'PRINTING', 'DONE', 'FAILED']).parse(req.query.status)
        : undefined;
      const jobs = await orderService.listPrintJobs(status, getTenantId(req));
      res.json({ jobs });
    } catch (err) {
      next(err);
    }
  });

  router.get('/print-agent-status', async (req: TenantScopedRequest, res, next) => {
    try {
      const agents = await tenantService.listPrintAgents(getTenantId(req));
      const anyOnline = agents.some((a) => a.online);
      res.json({ online: anyOnline, agents });
    } catch (err) {
      next(err);
    }
  });

  router.post('/print-jobs/:id/retry', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = getTenantId(req);
      const jobId = z.string().uuid().parse(req.params.id);
      const job = await orderService.retryPrintJob(jobId, tenantId);
      await auditService.record({
        tenantId,
        actorUserId: req.user?.sub,
        actorUsername: req.user?.username ?? 'staff',
        actorRole: req.user?.role ?? 'STAFF',
        action: 'PRINT_JOB_RETRIED',
        entityType: 'print_job',
        entityId: jobId,
        details: { orderId: job.orderId, couponType: job.couponType },
        ipAddress: req.ip,
        requestId: req.requestId,
      });
      res.json({ job });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/slots',
    requireAuth(['OWNER', 'MANAGER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const tenantId = getTenantId(req);
        const input = CreateSlotSchema.parse(req.body);
        const slot = await orderService.createPickupSlot(input, tenantId);
        await auditService.record({
          tenantId,
          actorUserId: req.user?.sub,
          actorUsername: req.user?.username ?? 'owner',
          actorRole: req.user?.role ?? 'OWNER',
          action: 'PICKUP_SLOT_CREATED',
          entityType: 'pickup_slot',
          entityId: slot.id,
          details: { label: slot.label, maxOrders: slot.maxOrders },
          ipAddress: req.ip,
          requestId: req.requestId,
        });
        res.status(201).json({ slot });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/summary', async (req: TenantScopedRequest, res, next) => {
    try {
      const date = req.query.date ? z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.query.date) : undefined;
      const summary = await orderService.getDailySummary(date, getTenantId(req));
      res.json({ summary });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/reports',
    requireAuth(['MANAGER', 'OWNER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const { range, date } = ReportQuerySchema.parse(req.query);
        const report = await orderService.getSalesReport(getTenantId(req), range, date);
        res.json({ report });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    '/reports/export.csv',
    requireAuth(['MANAGER', 'OWNER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const { range, date } = ReportQuerySchema.parse(req.query);
        const report = await orderService.getSalesReport(getTenantId(req), range, date);

        const lines: string[] = [
          'Section,Key,Count,Amount_INR',
          `Summary,Period (${report.fromDate} to ${report.toDate}),${report.totalOrders},${(report.grossRevenuePaise / 100).toFixed(2)}`,
          `Summary,Tax Collected,,${(report.taxCollectedPaise / 100).toFixed(2)}`,
          `Summary,Cancelled & Refunded,${report.cancelledOrders},${(report.refundedPaise / 100).toFixed(2)}`,
        ];
        for (const p of report.paymentMethodSplit) {
          lines.push(`PaymentSplit,${csvEscape(p.provider)},${p.count},${(p.amountPaise / 100).toFixed(2)}`);
        }
        for (const item of report.topItems) {
          lines.push(`TopItem,${csvEscape(item.itemName)},${item.quantity},${(item.revenuePaise / 100).toFixed(2)}`);
        }
        for (const h of report.peakHours) {
          if (h.count > 0) {
            lines.push(`PeakHour,${String(h.hour).padStart(2, '0')}:00,${h.count},`);
          }
        }

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="manasvi-foods-${report.range}-${report.toDate}.csv"`
        );
        res.send(lines.join('\n'));
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    '/analytics',
    requireAuth(['MANAGER', 'OWNER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const analytics = await orderService.getOwnerAnalytics(getTenantId(req));
        res.json({ analytics });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    '/audit-logs',
    requireAuth(['MANAGER', 'OWNER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const query = AuditQuerySchema.parse(req.query);
        const result = await auditService.listLogs(getTenantId(req), query);
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
