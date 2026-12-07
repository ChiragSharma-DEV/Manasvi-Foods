import { NextFunction, Response } from 'express';
import { AuthPayload, timingSafeHexEqual, UserRole, verifyAuthToken } from '../utils/crypto.js';
import { AppError, RequestWithContext } from './error.js';
import { TenantScopedRequest } from './tenant.js';

export const ACCESS_COOKIE_NAME = 'mf_access_token';
export const REFRESH_COOKIE_NAME = 'mf_refresh_token';
export const CSRF_COOKIE_NAME = 'mf_csrf_token';

export interface AuthenticatedRequest extends RequestWithContext {
  user?: AuthPayload;
  authTransport?: 'bearer' | 'cookie';
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function verifyCsrfIfCookieAuth(req: AuthenticatedRequest): void {
  if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) return;
  const cookieToken = req.cookies?.[CSRF_COOKIE_NAME] as string | undefined;
  const headerToken = req.headers['x-csrf-token'];
  if (!cookieToken || typeof headerToken !== 'string' || !timingSafeHexEqual(cookieToken, headerToken)) {
    throw new AppError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token');
  }
}

export function requireAuth(roles?: UserRole[]) {
  return (req: TenantScopedRequest, _res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    let token: string | undefined;
    let transport: 'bearer' | 'cookie' | undefined;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice('Bearer '.length).trim();
      transport = 'bearer';
    } else if (req.cookies?.[ACCESS_COOKIE_NAME]) {
      token = String(req.cookies[ACCESS_COOKIE_NAME]);
      transport = 'cookie';
    }

    if (!token || !transport) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }

    if (transport === 'cookie') {
      try {
        verifyCsrfIfCookieAuth(req);
      } catch (err) {
        next(err);
        return;
      }
    }

    try {
      const payload = verifyAuthToken(token);
      if (roles && !roles.includes(payload.role)) {
        next(new AppError(403, 'FORBIDDEN', 'Insufficient permissions'));
        return;
      }
      if (
        payload.role !== 'SUPER_ADMIN' &&
        req.tenant &&
        req.tenant.id !== payload.tenantId
      ) {
        next(new AppError(403, 'TENANT_MISMATCH', 'Access denied for this canteen tenant'));
        return;
      }
      req.user = payload;
      req.authTransport = transport;
      next();
    } catch {
      next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token'));
    }
  };
}
