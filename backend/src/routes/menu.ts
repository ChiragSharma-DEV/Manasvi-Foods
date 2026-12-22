import { Router } from 'express';
import { z } from 'zod';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { requireAuth } from '../middleware/auth.js';
import { TenantScopedRequest } from '../middleware/tenant.js';
import { AuditService } from '../services/auditService.js';
import { MenuService } from '../services/menuService.js';

const SafeImageUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((v) => !v || /^(\/|https?:\/\/)/i.test(v), 'Image URL must be a relative path or http(s) URL');

const CreateMenuSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(300).optional().default(''),
  category: z.string().trim().min(2).max(50),
  pricePaise: z.number().int().positive().max(1000000),
  isAvailable: z.boolean().optional().default(true),
  isVeg: z.boolean().optional().default(true),
  dailyStockLimit: z.number().int().min(0).max(10000).nullable().optional(),
  remainingStock: z.number().int().min(0).max(10000).nullable().optional(),
  lowStockThreshold: z.number().int().min(1).max(500).optional().default(5),
  imageUrl: SafeImageUrlSchema.optional().default(''),
});

const UpdateMenuSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().trim().max(300).optional(),
    category: z.string().trim().min(2).max(50).optional(),
    pricePaise: z.number().int().positive().max(1000000).optional(),
    isAvailable: z.boolean().optional(),
    isVeg: z.boolean().optional(),
    dailyStockLimit: z.number().int().min(0).max(10000).nullable().optional(),
    remainingStock: z.number().int().min(0).max(10000).nullable().optional(),
    lowStockThreshold: z.number().int().min(1).max(500).optional(),
    imageUrl: SafeImageUrlSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: 'At least one field is required' });

export function createMenuRouter(menuService: MenuService, auditService: AuditService): Router {
  const router = Router();

  router.get('/', async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const onlyAvailable = req.query.available === 'true';
      const items = await menuService.listMenu(onlyAvailable, tenantId);
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/',
    requireAuth(['OWNER', 'MANAGER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const tenantId = req.tenant?.id ?? req.user?.tenantId ?? DEFAULT_TENANT_ID;
        const input = CreateMenuSchema.parse(req.body);
        const item = await menuService.createItem(input, tenantId);
        await auditService.record({
          tenantId,
          actorUserId: req.user?.sub,
          actorUsername: req.user?.username ?? 'owner',
          actorRole: req.user?.role ?? 'OWNER',
          action: 'MENU_ITEM_CREATED',
          entityType: 'menu_item',
          entityId: item.id,
          details: { name: item.name, category: item.category, pricePaise: item.pricePaise },
          ipAddress: req.ip,
          requestId: req.requestId,
        });
        res.status(201).json({ item });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    '/reset-stock',
    requireAuth(['OWNER', 'MANAGER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const tenantId = req.tenant?.id ?? req.user?.tenantId ?? DEFAULT_TENANT_ID;
        const updatedCount = await menuService.resetDailyStocks(tenantId);
        await auditService.record({
          tenantId,
          actorUserId: req.user?.sub,
          actorUsername: req.user?.username ?? 'owner',
          actorRole: req.user?.role ?? 'OWNER',
          action: 'MENU_STOCK_RESET',
          entityType: 'menu_item',
          details: { updatedCount },
          ipAddress: req.ip,
          requestId: req.requestId,
        });
        res.json({ updatedCount });
      } catch (err) {
        next(err);
      }
    }
  );

  router.patch(
    '/:id',
    requireAuth(['OWNER', 'MANAGER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const tenantId = req.tenant?.id ?? req.user?.tenantId ?? DEFAULT_TENANT_ID;
        const id = z.string().uuid().parse(req.params.id);
        const patch = UpdateMenuSchema.parse(req.body);
        const item = await menuService.updateItem(id, patch, tenantId);
        await auditService.record({
          tenantId,
          actorUserId: req.user?.sub,
          actorUsername: req.user?.username ?? 'owner',
          actorRole: req.user?.role ?? 'OWNER',
          action: 'MENU_ITEM_UPDATED',
          entityType: 'menu_item',
          entityId: item.id,
          details: { name: item.name, patch },
          ipAddress: req.ip,
          requestId: req.requestId,
        });
        res.json({ item });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
