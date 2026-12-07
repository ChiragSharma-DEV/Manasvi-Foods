import { Router } from 'express';
import { z } from 'zod';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { TenantScopedRequest } from '../middleware/tenant.js';
import { OrderService } from '../services/orderService.js';

export function createDisplayRouter(orderService: OrderService): Router {
  const router = Router();

  router.get('/display', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const date = req.query.date ? z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.query.date) : undefined;
      const board = await orderService.getPublicDisplayBoard(date, tenantId);
      res.json(board);
    } catch (err) {
      next(err);
    }
  });

  router.get('/slots', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const date = req.query.date ? z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.query.date) : undefined;
      const slots = await orderService.listPickupSlots(date, tenantId);
      res.json({ slots });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
