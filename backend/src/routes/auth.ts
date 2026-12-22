import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { DbClient } from '../db/client.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import {
  ACCESS_COOKIE_NAME,
  AuthenticatedRequest,
  CSRF_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  requireAuth,
  verifyCsrfIfCookieAuth,
} from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';
import { createAuthRateLimiter } from '../middleware/rateLimit.js';
import { TenantScopedRequest } from '../middleware/tenant.js';
import { AuditService } from '../services/auditService.js';
import {
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  signAuthToken,
  UserRole,
  verifyAuthToken,
  verifyPassword,
} from '../utils/crypto.js';

const DUMMY_PASSWORD_HASH = hashPassword('dummy-timing-equalizer-secret');
import { nowIso } from '../utils/time.js';

const LoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
});

const RefreshBodySchema = z
  .object({
    refreshToken: z.string().min(16).max(256).optional(),
  })
  .optional();

function setAuthCookies(
  res: import('express').Response,
  accessToken: string,
  refreshToken: string,
  csrfToken: string,
  isProd: boolean
): void {
  const baseCookie = {
    sameSite: 'lax' as const,
    secure: isProd,
  };
  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    ...baseCookie,
    httpOnly: true,
    path: '/api',
    maxAge: 15 * 60 * 1000,
  });
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    ...baseCookie,
    httpOnly: true,
    path: '/api/auth',
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    ...baseCookie,
    httpOnly: false,
    path: '/',
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
}

function clearAuthCookies(res: import('express').Response, isProd: boolean): void {
  const opts = { sameSite: 'lax' as const, secure: isProd };
  res.clearCookie(ACCESS_COOKIE_NAME, { ...opts, path: '/api' });
  res.clearCookie(REFRESH_COOKIE_NAME, { ...opts, path: '/api/auth' });
  res.clearCookie(CSRF_COOKIE_NAME, { ...opts, path: '/' });
}

export function createAuthRouter(
  db: DbClient,
  auditService: AuditService,
  authLimiter = createAuthRateLimiter(),
  nodeEnv = env.NODE_ENV
): Router {
  const router = Router();
  const isProd = nodeEnv === 'production';

  router.post('/login', authLimiter, async (req: TenantScopedRequest, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
      const { username, password } = LoginSchema.parse(req.body);
      const lockCols =
        db.dialect === 'postgres'
          ? 'locked_until, EXTRACT(EPOCH FROM (locked_until - NOW())) AS lock_remaining_sec'
          : 'locked_until, NULL AS lock_remaining_sec';
      const userRes = await db.query<{
        id: string;
        tenant_id: string;
        username: string;
        password_hash: string;
        role: UserRole;
        failed_login_attempts: number;
        locked_until: string | null;
        lock_remaining_sec: number | null;
      }>(
        `SELECT id, tenant_id, username, password_hash, role, failed_login_attempts, ${lockCols}
         FROM users
         WHERE tenant_id = $1 AND username = $2`,
        [tenantId, username]
      );

      if (userRes.rowCount === 0) {
        // Equalize timing to mitigate username enumeration
        verifyPassword(password, DUMMY_PASSWORD_HASH);
        await auditService.record({
          tenantId,
          actorUsername: username,
          actorRole: 'ANONYMOUS',
          action: 'AUTH_LOGIN_FAILED',
          entityType: 'user',
          details: { reason: 'USER_NOT_FOUND' },
          ipAddress: req.ip,
          requestId: req.requestId,
        });
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }

      const user = userRes.rows[0];
      const nowMs = Date.now();
      const remainingSec =
        db.dialect === 'postgres'
          ? Number(user.lock_remaining_sec ?? 0)
          : user.locked_until
            ? Math.ceil((new Date(user.locked_until).getTime() - nowMs) / 1000)
            : 0;
      if (user.locked_until && remainingSec > 0) {
        const retryAfterSeconds = Math.ceil(remainingSec);
        res.setHeader('Retry-After', String(retryAfterSeconds));
        throw new AppError(
          423,
          'ACCOUNT_LOCKED',
          `Account temporarily locked due to repeated failed login attempts. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
          { retryAfterSeconds }
        );
      }

      if (!verifyPassword(password, user.password_hash)) {
        const nextFailures = Number(user.failed_login_attempts ?? 0) + 1;
        const shouldLock = nextFailures >= env.LOGIN_MAX_FAILURES;
        if (db.dialect === 'postgres') {
          await db.execute(
            `UPDATE users
             SET failed_login_attempts = failed_login_attempts + 1,
                 locked_until = CASE
                   WHEN failed_login_attempts + 1 >= $1 THEN NOW() + ($2 * INTERVAL '1 minute')
                   ELSE NULL
                 END
             WHERE id = $3`,
            [env.LOGIN_MAX_FAILURES, env.LOGIN_LOCKOUT_MINUTES, user.id]
          );
        } else {
          const lockedUntil = shouldLock
            ? new Date(nowMs + env.LOGIN_LOCKOUT_MINUTES * 60 * 1000).toISOString()
            : null;
          await db.execute(
            `UPDATE users
             SET failed_login_attempts = failed_login_attempts + 1,
                 locked_until = CASE WHEN failed_login_attempts + 1 >= $1 THEN $2 ELSE NULL END
             WHERE id = $3`,
            [env.LOGIN_MAX_FAILURES, lockedUntil, user.id]
          );
        }

        await auditService.record({
          tenantId: user.tenant_id,
          actorUserId: user.id,
          actorUsername: user.username,
          actorRole: user.role,
          action: shouldLock ? 'AUTH_ACCOUNT_LOCKED' : 'AUTH_LOGIN_FAILED',
          entityType: 'user',
          entityId: user.id,
          details: { failedAttempts: nextFailures, locked: shouldLock },
          ipAddress: req.ip,
          requestId: req.requestId,
        });

        if (shouldLock) {
          throw new AppError(
            423,
            'ACCOUNT_LOCKED',
            `Too many failed login attempts. Account locked for ${env.LOGIN_LOCKOUT_MINUTES} minutes.`,
            { retryAfterSeconds: env.LOGIN_LOCKOUT_MINUTES * 60 }
          );
        }
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }

      const upgradedHash = user.password_hash.startsWith('$2') ? user.password_hash : hashPassword(password);
      await db.execute(
        'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, password_hash = $1 WHERE id = $2',
        [upgradedHash, user.id]
      );

      const accessToken = signAuthToken({
        sub: user.id,
        username: user.username,
        role: user.role,
        tenantId: user.tenant_id,
      });
      const refreshToken = generateOpaqueToken(48);
      const csrfToken = generateOpaqueToken(24);
      if (db.dialect === 'postgres') {
        await db.execute(
          `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
           VALUES ($1, $2, $3, NOW() + ($4 * INTERVAL '1 day'), NOW())`,
          [crypto.randomUUID(), user.id, sha256Hex(refreshToken), env.REFRESH_TOKEN_TTL_DAYS]
        );
      } else {
        const refreshExpiresAt = new Date(
          nowMs + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000
        ).toISOString();
        await db.execute(
          `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [crypto.randomUUID(), user.id, sha256Hex(refreshToken), refreshExpiresAt, nowIso()]
        );
      }

      setAuthCookies(res, accessToken, refreshToken, csrfToken, isProd);

      await auditService.record({
        tenantId: user.tenant_id,
        actorUserId: user.id,
        actorUsername: user.username,
        actorRole: user.role,
        action: 'AUTH_LOGIN_SUCCESS',
        entityType: 'user',
        entityId: user.id,
        ipAddress: req.ip,
        requestId: req.requestId,
      });

      res.json({
        token: accessToken,
        csrfToken,
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
          tenantId: user.tenant_id,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/refresh', authLimiter, async (req: AuthenticatedRequest, res, next) => {
    try {
      const cookieRefresh = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
      const parsedBody = RefreshBodySchema.parse(req.body);
      const rawRefresh = cookieRefresh || parsedBody?.refreshToken;

      if (!rawRefresh) {
        throw new AppError(401, 'NO_REFRESH_TOKEN', 'Refresh token missing');
      }
      if (cookieRefresh) {
        verifyCsrfIfCookieAuth(req);
      }

      const tokenHash = sha256Hex(rawRefresh);
      const now = nowIso();
      const newRefresh = generateOpaqueToken(48);
      const newCsrf = generateOpaqueToken(24);

      const rotatedUser = await db.withTransaction(async (tx) => {
        const expiredExpr = tx.dialect === 'postgres' ? '(rt.expires_at <= NOW())' : '0';
        const rowRes = await tx.query<{
          id: string;
          user_id: string;
          expires_at: string;
          revoked_at: string | null;
          is_expired: boolean | number;
          username: string;
          role: UserRole;
          tenant_id: string;
        }>(
          `SELECT rt.id, rt.user_id, rt.expires_at, rt.revoked_at, ${expiredExpr} AS is_expired, u.username, u.role, u.tenant_id
           FROM refresh_tokens rt
           JOIN users u ON u.id = rt.user_id
           WHERE rt.token_hash = $1`,
          [tokenHash]
        );

        if (rowRes.rowCount === 0) {
          throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid');
        }
        const rt = rowRes.rows[0];
        const isExpired =
          tx.dialect === 'postgres'
            ? Boolean(rt.is_expired)
            : new Date(rt.expires_at).getTime() <= Date.now();
        if (rt.revoked_at || isExpired) {
          throw new AppError(401, 'EXPIRED_REFRESH_TOKEN', 'Refresh token expired or revoked');
        }

        if (tx.dialect === 'postgres') {
          const revRes = await tx.execute(
            'UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL',
            [rt.id]
          );
          if (revRes.rowCount === 0) {
            throw new AppError(401, 'EXPIRED_REFRESH_TOKEN', 'Refresh token already rotated');
          }
          await tx.execute(
            `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
             VALUES ($1, $2, $3, NOW() + ($4 * INTERVAL '1 day'), NOW())`,
            [crypto.randomUUID(), rt.user_id, sha256Hex(newRefresh), env.REFRESH_TOKEN_TTL_DAYS]
          );
        } else {
          const revRes = await tx.execute(
            'UPDATE refresh_tokens SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL',
            [now, rt.id]
          );
          if (revRes.rowCount === 0) {
            throw new AppError(401, 'EXPIRED_REFRESH_TOKEN', 'Refresh token already rotated');
          }
          const newExpiresAt = new Date(
            Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000
          ).toISOString();
          await tx.execute(
            `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
             VALUES ($1, $2, $3, $4, $5)`,
            [crypto.randomUUID(), rt.user_id, sha256Hex(newRefresh), newExpiresAt, now]
          );
        }

        return rt;
      });

      const accessToken = signAuthToken({
        sub: rotatedUser.user_id,
        username: rotatedUser.username,
        role: rotatedUser.role,
        tenantId: rotatedUser.tenant_id,
      });

      setAuthCookies(res, accessToken, newRefresh, newCsrf, isProd);
      res.json({
        token: accessToken,
        csrfToken: newCsrf,
        user: {
          id: rotatedUser.user_id,
          username: rotatedUser.username,
          role: rotatedUser.role,
          tenantId: rotatedUser.tenant_id,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', authLimiter, async (req: TenantScopedRequest, res, next) => {
    try {
      const cookieRefresh = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
      const parsedBody = RefreshBodySchema.parse(req.body);
      const tokenToRevoke = cookieRefresh || parsedBody?.refreshToken;
      if (cookieRefresh) {
        verifyCsrfIfCookieAuth(req);
      }
      if (tokenToRevoke) {
        await db.execute('UPDATE refresh_tokens SET revoked_at = $1 WHERE token_hash = $2', [
          nowIso(),
          sha256Hex(tokenToRevoke),
        ]);
      }

      let actor = req.user ?? null;
      if (!actor) {
        const authHeader = req.headers.authorization;
        const rawToken =
          authHeader && authHeader.startsWith('Bearer ')
            ? authHeader.slice('Bearer '.length).trim()
            : (req.cookies?.[ACCESS_COOKIE_NAME] as string | undefined);
        if (rawToken) {
          try {
            actor = verifyAuthToken(rawToken);
          } catch {
            actor = null;
          }
        }
      }

      if (actor) {
        await auditService.record({
          tenantId: actor.tenantId,
          actorUserId: actor.sub,
          actorUsername: actor.username,
          actorRole: actor.role,
          action: 'AUTH_LOGOUT',
          entityType: 'user',
          entityId: actor.sub,
          ipAddress: req.ip,
          requestId: req.requestId,
        });
      }
      clearAuthCookies(res, isProd);
      res.json({ status: 'ok' });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth(), (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  return router;
}
