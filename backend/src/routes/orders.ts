import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import {
  ACCESS_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  verifyCsrfIfCookieAuth,
} from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';
import { TenantScopedRequest } from '../middleware/tenant.js';
import { AuditService } from '../services/auditService.js';
import { OrderService } from '../services/orderService.js';
import {
  generateOpaqueToken,
  signOrderAccessToken,
  verifyAuthToken,
  verifyOrderAccessToken,
} from '../utils/crypto.js';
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

function extractStaffFromRequest(req: import('express').Request) {
  const authHeader = req.headers.authorization;
  let raw: string | undefined;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    raw = authHeader.slice('Bearer '.length).trim();
  } else if (req.cookies?.[ACCESS_COOKIE_NAME]) {
    raw = String(req.cookies[ACCESS_COOKIE_NAME]);
  }
  if (!raw) return null;
  try {
    return verifyAuthToken(raw);
  } catch {
    return null;
  }
}

function extractOrderAccessToken(
  req: import('express').Request,
  orderId: string
): { token: string; fromCookie: boolean } | null {
  const headerToken = req.headers['x-order-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return { token: headerToken.trim(), fromCookie: false };
  }
  const cookieToken = req.cookies?.[`mf_order_access_${orderId}`];
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return { token: cookieToken.trim(), fromCookie: true };
  }
  return null;
}

export function createOrdersRouter(
  orderService: OrderService,
  auditService: AuditService,
  nodeEnv = env.NODE_ENV
): Router {
  const router = Router();
  const isProd = nodeEnv === 'production';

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
      const student = extractStudentFromRequest(req, true);
      const validStudent = student && student.tenantId === tenantId ? student : null;
      const order = await orderService.createOrder({
        ...input,
        tenantId,
        studentId: validStudent?.sub ?? null,
        studentPhone: input.studentPhone ?? validStudent?.phone,
      });
      const orderAccessToken = signOrderAccessToken(order.id, tenantId);
      res.cookie(`mf_order_access_${order.id}`, orderAccessToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProd,
        path: '/api/orders',
        maxAge: 24 * 60 * 60 * 1000,
      });
      if (!req.cookies?.[CSRF_COOKIE_NAME]) {
        res.cookie(CSRF_COOKIE_NAME, generateOpaqueToken(24), {
          httpOnly: false,
          sameSite: 'lax',
          secure: isProd,
          path: '/',
          maxAge: 24 * 60 * 60 * 1000,
        });
      }
      res.status(201).json({ order, orderAccessToken });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const orderId = z.string().uuid().parse(req.params.id);
      const staff = extractStaffFromRequest(req);
      const validStaff = staff && staff.tenantId === tenantId ? staff : null;
      const student = extractStudentFromRequest(req);
      const validStudent = student && student.tenantId === tenantId ? student : null;
      const access = extractOrderAccessToken(req, orderId);
      const hasOrderAccessToken = Boolean(
        access && verifyOrderAccessToken(access.token, orderId, tenantId)
      );

      if (!validStaff && !validStudent && !hasOrderAccessToken) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication or order access token required');
      }

      const order = await orderService.getOrderById(orderId, false, tenantId);
      if (!validStaff && !hasOrderAccessToken) {
        if (!validStudent || !order.studentId || order.studentId !== validStudent.sub) {
          throw new AppError(403, 'FORBIDDEN', 'You can only view your own orders');
        }
      }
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
      const student = extractStudentFromRequest(req, true);
      const validStudent = student && student.tenantId === tenantId ? student : null;
      const access = extractOrderAccessToken(req, orderId);
      if (access?.fromCookie) {
        verifyCsrfIfCookieAuth(req);
      }
      const hasOrderAccessToken = Boolean(
        access && verifyOrderAccessToken(access.token, orderId, tenantId)
      );
      const result = await orderService.cancelOrRefundOrder({
        tenantId,
        orderId,
        actorType: 'STUDENT',
        reason: body?.reason,
        studentId: validStudent?.sub,
        studentPhone: validStudent?.phone,
        hasOrderAccessToken,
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
