import { Router } from 'express';
import { z } from 'zod';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { requireAuth } from '../middleware/auth.js';
import { TenantScopedRequest } from '../middleware/tenant.js';
import { AuditService } from '../services/auditService.js';
import { TenantService } from '../services/tenantService.js';

const UpdateTenantSettingsSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  logoUrl: z
    .string()
    .trim()
    .max(500)
    .refine((v) => !v || /^(\/|https?:\/\/)/i.test(v), 'Logo URL must be a relative path or http(s) URL')
    .optional(),
  brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  gstNumber: z.string().trim().max(24).optional(),
  gstRateBps: z.number().int().min(0).max(2800).optional(),
  avgPrepMinutes: z.number().int().min(1).max(60).optional(),
  openingHours: z
    .object({
      open: z.string().regex(/^\d{2}:\d{2}$/),
      close: z.string().regex(/^\d{2}:\d{2}$/),
    })
    .optional(),
  slotRules: z
    .object({
      maxOrdersPerSlot: z.number().int().min(1).max(500),
    })
    .optional(),
  printerConfig: z
    .object({
      paperWidth: z.union([z.literal(58), z.literal(80)]),
    })
    .optional(),
  paymentKeys: z
    .object({
      keyId: z.string().trim().min(4).max(128),
      keySecret: z.string().trim().min(4).max(128),
      webhookSecret: z.string().trim().min(4).max(128),
    })
    .nullable()
    .optional(),
});

const CreateTenantSchema = z.object({
  slug: z.string().trim().regex(/^[a-z0-9-]{3,40}$/, 'Slug must be lowercase alphanumeric + hyphens'),
  name: z.string().trim().min(2).max(100),
  brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  gstNumber: z.string().trim().max(24).optional(),
  gstRateBps: z.number().int().min(0).max(2800).optional(),
  ownerUsername: z.string().trim().min(3).max(40),
  ownerPassword: z.string().min(8).max(128),
});

const CreateAgentSchema = z.object({
  name: z.string().trim().min(2).max(80),
  paperWidth: z.union([z.literal(58), z.literal(80)]).optional().default(80),
});

export function createTenantRouter(tenantService: TenantService, auditService: AuditService): Router {
  const router = Router();

  router.get('/tenant/public', (req: TenantScopedRequest, res) => {
    const t = req.tenant;
    if (!t) {
      res.status(404).json({ error: 'TENANT_NOT_FOUND', message: 'Tenant not found' });
      return;
    }
    res.json({
      tenant: {
        id: t.id,
        slug: t.slug,
        name: t.name,
        logoUrl: t.logoUrl,
        brandColor: t.brandColor,
        gstNumber: t.gstNumber,
        gstRateBps: t.gstRateBps,
        openingHours: t.openingHours,
        avgPrepMinutes: t.avgPrepMinutes,
      },
    });
  });

  router.get(
    '/tenant/settings',
    requireAuth(['OWNER', 'MANAGER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const tenantId = req.tenant?.id ?? req.user?.tenantId ?? DEFAULT_TENANT_ID;
        const tenant = await tenantService.getTenantById(tenantId);
        res.json({ tenant });
      } catch (err) {
        next(err);
      }
    }
  );

  router.patch(
    '/tenant/settings',
    requireAuth(['OWNER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const tenantId = req.tenant?.id ?? req.user?.tenantId ?? DEFAULT_TENANT_ID;
        const patch = UpdateTenantSettingsSchema.parse(req.body);
        const tenant = await tenantService.updateTenantSettings(tenantId, patch);
        await auditService.record({
          tenantId,
          actorUserId: req.user?.sub,
          actorUsername: req.user?.username ?? 'owner',
          actorRole: req.user?.role ?? 'OWNER',
          action: 'TENANT_SETTINGS_UPDATED',
          entityType: 'tenant',
          entityId: tenantId,
          details: { ...patch, paymentKeys: patch.paymentKeys ? '[REDACTED]' : patch.paymentKeys },
          ipAddress: req.ip,
          requestId: req.requestId,
        });
        res.json({ tenant });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    '/tenant/print-agents',
    requireAuth(['OWNER', 'MANAGER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const tenantId = req.tenant?.id ?? req.user?.tenantId ?? DEFAULT_TENANT_ID;
        const agents = await tenantService.listPrintAgents(tenantId);
        res.json({ agents });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    '/tenant/print-agents',
    requireAuth(['OWNER', 'SUPER_ADMIN']),
    async (req: TenantScopedRequest, res, next) => {
      try {
        const tenantId = req.tenant?.id ?? req.user?.tenantId ?? DEFAULT_TENANT_ID;
        const input = CreateAgentSchema.parse(req.body);
        const created = await tenantService.createPrintAgent(tenantId, input.name, input.paperWidth);
        await auditService.record({
          tenantId,
          actorUserId: req.user?.sub,
          actorUsername: req.user?.username ?? 'owner',
          actorRole: req.user?.role ?? 'OWNER',
          action: 'PRINT_AGENT_CREATED',
          entityType: 'print_agent',
          entityId: created.agent.id,
          details: { name: created.agent.name, keyPrefix: created.agent.keyPrefix },
          ipAddress: req.ip,
          requestId: req.requestId,
        });
        res.status(201).json(created);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/platform/tenants', requireAuth(['SUPER_ADMIN']), async (_req, res, next) => {
    try {
      const tenants = await tenantService.listTenants();
      res.json({ tenants });
    } catch (err) {
      next(err);
    }
  });

  router.post('/platform/tenants', requireAuth(['SUPER_ADMIN']), async (req: TenantScopedRequest, res, next) => {
    try {
      const input = CreateTenantSchema.parse(req.body);
      const created = await tenantService.createTenant(input);
      await auditService.record({
        tenantId: created.tenant.id,
        actorUserId: req.user?.sub,
        actorUsername: req.user?.username ?? 'superadmin',
        actorRole: 'SUPER_ADMIN',
        action: 'TENANT_CREATED',
        entityType: 'tenant',
        entityId: created.tenant.id,
        details: { slug: created.tenant.slug, name: created.tenant.name },
        ipAddress: req.ip,
        requestId: req.requestId,
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
