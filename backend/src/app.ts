import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Express } from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { DbClient } from './db/client.js';
import { DEFAULT_TENANT_ID } from './db/migrations/001_saas_multitenant.js';
import { buildOpenApiSpec, renderDocsHtml } from './docs/openapi.js';
import { AppError, errorHandler, requestIdMiddleware } from './middleware/error.js';
import { ACCESS_COOKIE_NAME, requireAuth } from './middleware/auth.js';
import { createApiRateLimiter, createAuthRateLimiter } from './middleware/rateLimit.js';
import { resolveTenantMiddleware, TenantScopedRequest } from './middleware/tenant.js';
import { MockNotificationAdapter, NotificationAdapter } from './notifications/notificationAdapter.js';
import { MockOtpAdapter, OtpAdapter } from './notifications/otpAdapter.js';
import { PaymentAdapter } from './payments/adapter.js';
import { createAuthRouter } from './routes/auth.js';
import { createDisplayRouter } from './routes/display.js';
import { createMenuRouter } from './routes/menu.js';
import { createOrdersRouter } from './routes/orders.js';
import { createPaymentsRouter } from './routes/payments.js';
import { createPrintAgentRouter } from './routes/printAgent.js';
import { createStaffRouter } from './routes/staff.js';
import { createStudentRouter } from './routes/student.js';
import { createTenantRouter } from './routes/tenant.js';
import { AuditService } from './services/auditService.js';
import { MenuService } from './services/menuService.js';
import { OrderService } from './services/orderService.js';
import { StudentService } from './services/studentService.js';
import { TenantService } from './services/tenantService.js';
import { OrderUpdateEvent, realtimeBus } from './utils/events.js';
import { verifyAuthToken } from './utils/crypto.js';
import { logJson } from './utils/logger.js';

export interface AppDependencies {
  db: DbClient;
  paymentAdapter: PaymentAdapter;
  otpAdapter?: OtpAdapter;
  notificationAdapter?: NotificationAdapter;
  rateLimitMax?: number;
  authRateLimitMax?: number;
  nodeEnv?: 'development' | 'test' | 'production';
  corsOrigins?: string[];
  nowFn?: () => Date;
}

export function createApp(deps: AppDependencies): {
  app: Express;
  orderService: OrderService;
  menuService: MenuService;
  auditService: AuditService;
  studentService: StudentService;
  tenantService: TenantService;
} {
  const app = express();
  const nodeEnv = deps.nodeEnv ?? env.NODE_ENV;
  if (nodeEnv === 'production' && deps.paymentAdapter.providerName === 'MOCK') {
    throw new Error('Cannot start app with MockPaymentAdapter when NODE_ENV=production');
  }

  const notificationAdapter = deps.notificationAdapter ?? new MockNotificationAdapter(deps.db);
  if (
    nodeEnv === 'production' &&
    (notificationAdapter.isMock || notificationAdapter.providerName.startsWith('MOCK'))
  ) {
    throw new Error('Cannot start app with MockNotificationAdapter when NODE_ENV=production');
  }

  const otpAdapter = deps.otpAdapter ?? new MockOtpAdapter();
  if (nodeEnv === 'production' && (otpAdapter.isMock || otpAdapter.providerName.startsWith('MOCK'))) {
    throw new Error('Cannot start app with MockOtpAdapter when NODE_ENV=production');
  }

  const auditService = new AuditService(deps.db);
  const orderService = new OrderService(deps.db, deps.paymentAdapter, notificationAdapter, auditService, deps.nowFn);
  const menuService = new MenuService(deps.db);
  const studentService = new StudentService(deps.db, otpAdapter);
  const tenantService = new TenantService(deps.db);

  let httpRequestsTotal = 0;
  let httpErrorsTotal = 0;
  const startedAtMs = Date.now();

  const allowedOrigins = new Set(
    (deps.corsOrigins ?? env.CORS_ORIGIN.split(','))
      .map((s) => s.trim())
      .filter(Boolean)
  );
  // In local development only, allow private RFC1918 LAN origins (e.g. phone hotspot demos)
  const devLanOriginRe =
    /^http:\/\/(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|localhost|127\.0\.0\.1):(5173|4173)$/;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);

  // Structured JSON access logging & basic metrics counter
  app.use((req: TenantScopedRequest, res, next) => {
    const start = Date.now();
    httpRequestsTotal++;
    res.on('finish', () => {
      if (res.statusCode >= 500) httpErrorsTotal++;
      logJson('info', 'http_request', {
        requestId: req.requestId,
        method: req.method,
        path: req.originalUrl.replace(/([?&](?:accessToken|token|key|secret)=)[^&]+/gi, '$1[REDACTED]'),
        statusCode: res.statusCode,
        durationMs: Date.now() - start,
        tenantId: req.tenant?.id,
        userId: req.user?.sub,
      });
    });
    next();
  });

  app.use(
    helmet({
      contentSecurityPolicy: nodeEnv === 'production' ? undefined : false,
    })
  );
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        if (nodeEnv === 'development' && !deps.corsOrigins && devLanOriginRe.test(origin)) {
          callback(null, true);
          return;
        }
        callback(new AppError(403, 'CORS_FORBIDDEN', `Origin ${origin} is not allowed by CORS policy`));
      },
      credentials: true,
    })
  );
  app.use(cookieParser());

  // Kubernetes / Load-balancer observability probes
  app.get('/healthz', (_req, res) => {
    res.json({ status: 'alive', service: 'manasvi-foods-backend', uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000) });
  });

  app.get('/api/openapi.json', (req, res, next) => {
    if (nodeEnv === 'production') {
      requireAuth(['OWNER', 'MANAGER', 'SUPER_ADMIN'])(req, res, (err?: unknown) => {
        if (err) {
          next(err);
          return;
        }
        res.json(buildOpenApiSpec());
      });
      return;
    }
    res.json(buildOpenApiSpec());
  });

  app.get('/api/docs', (req, res, next) => {
    if (nodeEnv === 'production') {
      requireAuth(['OWNER', 'MANAGER', 'SUPER_ADMIN'])(req, res, (err?: unknown) => {
        if (err) {
          next(err);
          return;
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(renderDocsHtml());
      });
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderDocsHtml());
  });

  app.get('/readyz', async (_req, res) => {
    try {
      await deps.db.query('SELECT 1');
      res.json({ status: 'ready', dbDialect: deps.db.dialect });
    } catch (err) {
      res.status(503).json({
        status: 'not_ready',
        error: nodeEnv === 'production' ? 'Database unavailable' : err instanceof Error ? err.message : 'DB unavailable',
      });
    }
  });

  app.get('/metrics', async (req, res, next) => {
    if (nodeEnv === 'production') {
      let authorized = false;
      requireAuth(['OWNER', 'MANAGER', 'SUPER_ADMIN'])(req, res, (err?: unknown) => {
        if (err) {
          next(err);
          return;
        }
        authorized = true;
      });
      if (!authorized) return;
    }
    try {
      const [ordersRes, pendingJobsRes, failedJobsRes] = await Promise.all([
        deps.db.query<{ cnt: string | number }>("SELECT COUNT(*) AS cnt FROM orders WHERE status != 'PENDING_PAYMENT'"),
        deps.db.query<{ cnt: string | number }>("SELECT COUNT(*) AS cnt FROM print_jobs WHERE status = 'PENDING'"),
        deps.db.query<{ cnt: string | number }>("SELECT COUNT(*) AS cnt FROM print_jobs WHERE status = 'FAILED'"),
      ]);
      const uptimeSeconds = Math.floor((Date.now() - startedAtMs) / 1000);
      const totalOrders = Number(ordersRes.rows[0]?.cnt ?? 0);
      const pendingPrintJobs = Number(pendingJobsRes.rows[0]?.cnt ?? 0);
      const failedPrintJobs = Number(failedJobsRes.rows[0]?.cnt ?? 0);

      if (req.query.format === 'json') {
        res.json({
          httpRequestsTotal,
          httpErrorsTotal,
          totalOrders,
          pendingPrintJobs,
          failedPrintJobs,
          uptimeSeconds,
        });
        return;
      }

      res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.send(
        [
          '# HELP mf_http_requests_total Total HTTP requests handled',
          '# TYPE mf_http_requests_total counter',
          `mf_http_requests_total ${httpRequestsTotal}`,
          '# HELP mf_http_errors_total Total 5xx HTTP responses',
          '# TYPE mf_http_errors_total counter',
          `mf_http_errors_total ${httpErrorsTotal}`,
          '# HELP mf_orders_confirmed_total Total confirmed/paid/active orders',
          '# TYPE mf_orders_confirmed_total gauge',
          `mf_orders_confirmed_total ${totalOrders}`,
          '# HELP mf_print_jobs_pending Current pending print jobs',
          '# TYPE mf_print_jobs_pending gauge',
          `mf_print_jobs_pending ${pendingPrintJobs}`,
          '# HELP mf_print_jobs_failed Current failed print jobs',
          '# TYPE mf_print_jobs_failed gauge',
          `mf_print_jobs_failed ${failedPrintJobs}`,
          '# HELP mf_process_uptime_seconds Backend uptime in seconds',
          '# TYPE mf_process_uptime_seconds gauge',
          `mf_process_uptime_seconds ${uptimeSeconds}`,
        ].join('\n')
      );
    } catch (err) {
      res.status(500).json({
        error: 'METRICS_ERROR',
        message: nodeEnv === 'production' ? 'Metrics unavailable' : (err as Error).message,
      });
    }
  });

  const apiLimiter = createApiRateLimiter(deps.rateLimitMax ?? env.RATE_LIMIT_MAX);
  const authLimiter = createAuthRateLimiter(deps.authRateLimitMax ?? env.AUTH_RATE_LIMIT_MAX);

  app.use('/api', apiLimiter);

  // Mount payments router BEFORE global express.json() so /webhook receives raw Buffer body
  app.use('/api/payments', createPaymentsRouter(orderService, deps.paymentAdapter, nodeEnv));

  // Global JSON & URL-encoded body parsers with strict size limits
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  // Per-tenant Print Agent API (authenticated via X-Print-Agent-Key)
  app.use('/api/print-agent', createPrintAgentRouter(deps.db, tenantService));

  // Resolve tenant context for all remaining /api routes
  app.use('/api', resolveTenantMiddleware(tenantService));

  app.get('/api/health', (req: TenantScopedRequest, res) => {
    res.json({
      status: 'ok',
      nodeEnv,
      dbDialect: deps.db.dialect,
      paymentProvider: deps.paymentAdapter.providerName,
      allowMockPayment: nodeEnv !== 'production' && deps.paymentAdapter.providerName === 'MOCK',
      canteenName: req.tenant?.name ?? env.CANTEEN_NAME,
      tenant: req.tenant
        ? {
            id: req.tenant.id,
            slug: req.tenant.slug,
            name: req.tenant.name,
            logoUrl: req.tenant.logoUrl,
            brandColor: req.tenant.brandColor,
            gstNumber: req.tenant.gstNumber,
            gstRateBps: req.tenant.gstRateBps,
          }
        : null,
    });
  });

  // SSE stream for live order & queue updates (tenant-scoped)
  app.get('/api/events', (req: TenantScopedRequest, res) => {
    const tenantId = req.tenant?.id ?? DEFAULT_TENANT_ID;
    let isStaff = false;
    const authHeader = req.headers.authorization;
    const rawToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : (req.cookies?.[ACCESS_COOKIE_NAME] as string | undefined);
    if (rawToken) {
      try {
        const staffPayload = verifyAuthToken(rawToken);
        isStaff =
          staffPayload.tenantId === tenantId &&
          ['STAFF', 'MANAGER', 'OWNER', 'SUPER_ADMIN'].includes(staffPayload.role);
      } catch {
        isStaff = false;
      }
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const onEvent = (event: OrderUpdateEvent) => {
      if (event.tenantId !== tenantId) return;
      if (event.type === 'print_job.updated' && !isStaff) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    realtimeBus.on('update', onEvent);
    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      realtimeBus.off('update', onEvent);
    });
  });

  app.use('/api', createTenantRouter(tenantService, auditService));
  app.use('/api', createDisplayRouter(orderService));
  app.use('/api/auth', createAuthRouter(deps.db, auditService, authLimiter, nodeEnv));
  app.use('/api/student', createStudentRouter(studentService, orderService, authLimiter, nodeEnv));
  app.use('/api/menu', createMenuRouter(menuService, auditService));
  app.use('/api/orders', createOrdersRouter(orderService, auditService, nodeEnv));
  app.use('/api/staff', createStaffRouter(orderService, auditService, tenantService));

  app.use(errorHandler);

  return { app, orderService, menuService, auditService, studentService, tenantService };
}
