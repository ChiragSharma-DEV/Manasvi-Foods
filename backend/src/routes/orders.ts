import { Router } from 'express';
import { z } from 'zod';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { TenantScopedRequest } from '../middleware/tenant.js';
import { AuditService } from '../services/auditService.js';
import { OrderService } from '../services/orderService.js';
import { extractStudentFromRequest } from './student.js';

const CreateOrderSchema = z.object({
  studentName: z.string().trim().min(1).max(80).default('Student'),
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

const CancelOrderSchema = z
  .object({
    reason: z.string().trim().max(200).optional(),
  })
  .optional();

export function createOrdersRouter(orderService: OrderService, auditService: AuditService): Router {
  const router = Router();

  router.get('/estimate', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const estimate = await orderService.getQueueEstimate(tenantId);
      res.json(estimate);
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const input = CreateOrderSchema.parse(req.body);
      const student = extractStudentFromRequest(req);
      const validStudent = student && student.tenantId === tenantId ? student : null;
      const order = await orderService.createOrder({
        ...input,
        tenantId,
        studentId: validStudent?.sub ?? null,
        studentPhone: input.studentPhone ?? validStudent?.phone,
      });
      res.status(201).json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const orderId = z.string().uuid().parse(req.params.id);
      const order = await orderService.getOrderById(orderId, false, tenantId);
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/cancel', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const orderId = z.string().uuid().parse(req.params.id);
      const body = CancelOrderSchema.parse(req.body);
      const student = extractStudentFromRequest(req);
      const validStudent = student && student.tenantId === tenantId ? student : null;
      const result = await orderService.cancelOrRefundOrder({
        tenantId,
        orderId,
        actorType: 'STUDENT',
        reason: body?.reason,
        studentId: validStudent?.sub,
        studentPhone: validStudent?.phone,
      });

      if (!result.alreadyCancelled) {
        await auditService.record({
          tenantId,
          actorUserId: validStudent?.sub ?? null,
          actorUsername: validStudent?.phone ?? result.order.studentName,
          actorRole: 'STUDENT',
          action: 'ORDER_CANCELLED_BY_STUDENT',
          entityType: 'order',
          entityId: result.order.id,
          details: {
            tokenNo: result.order.tokenNo,
            refundStatus: result.order.refundStatus,
            refundAmountPaise: result.order.refundAmountPaise,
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

  return router;
}
