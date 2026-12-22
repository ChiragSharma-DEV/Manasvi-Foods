import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { CSRF_COOKIE_NAME, verifyCsrfIfCookieAuth } from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';
import { createAuthRateLimiter } from '../middleware/rateLimit.js';
import { TenantScopedRequest } from '../middleware/tenant.js';
import { OrderService } from '../services/orderService.js';
import { StudentService, verifyStudentToken } from '../services/studentService.js';
import { generateOpaqueToken } from '../utils/crypto.js';

export const STUDENT_COOKIE_NAME = 'mf_student_token';

const RequestOtpSchema = z.object({
  phone: z.string().trim().min(10).max(16),
});

const VerifyOtpSchema = z.object({
  phone: z.string().trim().min(10).max(16),
  otp: z.string().trim().regex(/^\d{6}$/, 'OTP must be 6 digits'),
  name: z.string().trim().min(1).max(80).optional(),
});

export function extractStudentFromRequest(
  req: import('express').Request,
  requireCsrfOnCookie = false
) {
  const authHeader = req.headers.authorization;
  let token: string | undefined;
  let fromCookie = false;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else if (req.cookies?.[STUDENT_COOKIE_NAME]) {
    token = String(req.cookies[STUDENT_COOKIE_NAME]);
    fromCookie = true;
  }
  if (!token) return null;
  if (fromCookie && requireCsrfOnCookie) {
    verifyCsrfIfCookieAuth(req);
  }
  try {
    return verifyStudentToken(token);
  } catch {
    return null;
  }
}

export function createStudentRouter(
  studentService: StudentService,
  orderService: OrderService,
  authLimiter = createAuthRateLimiter(),
  nodeEnv = env.NODE_ENV
): Router {
  const router = Router();
  const isProd = nodeEnv === 'production';

  router.post('/otp/request', authLimiter, async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const { phone } = RequestOtpSchema.parse(req.body);
      const result = await studentService.requestOtp(phone, tenantId, req.tenant?.name);
      res.json({ status: 'sent', ...result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/otp/verify', authLimiter, async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const { phone, otp, name } = VerifyOtpSchema.parse(req.body);
      const result = await studentService.verifyOtp(phone, otp, name, tenantId);
      res.cookie(STUDENT_COOKIE_NAME, result.token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProd,
        path: '/api',
        maxAge: 30 * 24 * 60 * 60 * 1000,
      });
      if (!req.cookies?.[CSRF_COOKIE_NAME]) {
        res.cookie(CSRF_COOKIE_NAME, generateOpaqueToken(24), {
          httpOnly: false,
          sameSite: 'lax',
          secure: isProd,
          path: '/',
          maxAge: 30 * 24 * 60 * 60 * 1000,
        });
      }
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', (req: TenantScopedRequest, res, next) => {
    const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
    const student = extractStudentFromRequest(req);
    if (!student || student.tenantId !== tenantId) {
      next(new AppError(401, 'UNAUTHORIZED', 'Student sign-in required'));
      return;
    }
    res.json({
      student: { id: student.sub, tenantId: student.tenantId, phone: student.phone, name: student.name },
    });
  });

  router.get('/orders', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const student = extractStudentFromRequest(req);
      if (!student || student.tenantId !== tenantId) {
        throw new AppError(401, 'UNAUTHORIZED', 'Student sign-in required');
      }
      const orders = await orderService.listStudentOrders(student.sub, student.phone, tenantId);
      res.json({ orders });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', (req, res) => {
    if (req.cookies?.[STUDENT_COOKIE_NAME]) {
      verifyCsrfIfCookieAuth(req);
    }
    res.clearCookie(STUDENT_COOKIE_NAME, { sameSite: 'lax', secure: isProd, path: '/api' });
    res.json({ status: 'ok' });
  });

  return router;
}
