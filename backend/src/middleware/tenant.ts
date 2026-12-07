import { NextFunction, Response } from 'express';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { TenantDto, TenantService } from '../services/tenantService.js';
import { AuthenticatedRequest } from './auth.js';

export interface TenantScopedRequest extends AuthenticatedRequest {
  tenant?: TenantDto;
}

export function resolveTenantMiddleware(tenantService: TenantService) {
  return async (req: TenantScopedRequest, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const headerSlug = req.headers['x-tenant-slug'];
      const querySlug = typeof req.query.tenant === 'string' ? req.query.tenant : undefined;
      const requested =
        (typeof headerSlug === 'string' && headerSlug.trim()) ||
        (querySlug && querySlug.trim()) ||
        undefined;

      if (requested) {
        req.tenant = await tenantService.resolveTenantBySlugOrId(requested);
      } else {
        req.tenant = await tenantService.getTenantById(DEFAULT_TENANT_ID);
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
