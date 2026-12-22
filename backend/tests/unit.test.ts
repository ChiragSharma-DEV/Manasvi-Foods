import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_JWT_SECRET,
  DEFAULT_QR_HMAC_SECRET,
  DEFAULT_STAFF_PASSWORD,
  loadEnv,
} from '../src/config/env.js';
import { DbClient } from '../src/db/client.js';
import { WebhookNotificationAdapter } from '../src/notifications/notificationAdapter.js';
import { WebhookOtpAdapter } from '../src/notifications/otpAdapter.js';
import { MockPaymentAdapter } from '../src/payments/mock.js';
import { RazorpayPaymentAdapter } from '../src/payments/razorpay.js';
import { hashPassword, verifyPassword } from '../src/utils/crypto.js';
import { createTestDbContext, TestDbContext } from './testDbHelper.js';

describe('Unit: Token Counter, Idempotency, Server Pricing, Cash Order, Validation, Rate Limiting & Prod Guards', () => {
  let ctx: TestDbContext;
  let db: DbClient;
  let paymentAdapter: MockPaymentAdapter;

  beforeEach(async () => {
    ctx = await createTestDbContext('canteen-unit-');
    db = ctx.db;
    paymentAdapter = new MockPaymentAdapter('test-secret-key');
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it('generates sequential daily tokens and resets on a new date', async () => {
    const { orderService } = createApp({ db, paymentAdapter });
    const menuRes = await db.query<{ id: string }>('SELECT id FROM menu_items LIMIT 1');
    const itemId = menuRes.rows[0].id;

    const o1 = await orderService.createOrder({
      studentName: 'Student A',
      items: [{ menuItemId: itemId, quantity: 1 }],
    });
    const o2 = await orderService.createOrder({
      studentName: 'Student B',
      items: [{ menuItemId: itemId, quantity: 1 }],
    });
    const o3 = await orderService.createOrder({
      studentName: 'Student C',
      items: [{ menuItemId: itemId, quantity: 1 }],
    });

    const c1 = await orderService.confirmPayment({
      gatewayOrderId: o1.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_day1_1',
      tokenDateOverride: '2026-12-05',
    });
    const c2 = await orderService.confirmPayment({
      gatewayOrderId: o2.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_day1_2',
      tokenDateOverride: '2026-12-05',
    });
    const c3 = await orderService.confirmPayment({
      gatewayOrderId: o3.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_day2_1',
      tokenDateOverride: '2026-12-06',
    });

    expect(c1.order.tokenNo).toBe(1);
    expect(c2.order.tokenNo).toBe(2);
    expect(c3.order.tokenNo).toBe(1);
    expect(c3.order.tokenDate).toBe('2026-12-06');
  });

  it('is strictly idempotent on duplicate payment confirmation and duplicate webhooks', async () => {
    const { app } = createApp({ db, paymentAdapter });
    const menuRes = await db.query<{ id: string; price_paise: number }>(
      'SELECT id, price_paise FROM menu_items LIMIT 1'
    );
    const item = menuRes.rows[0];

    const createRes = await request(app)
      .post('/api/orders')
      .send({ studentName: 'Idem Student', items: [{ menuItemId: item.id, quantity: 2 }] })
      .expect(201);

    const order = createRes.body.order;
    const gwOrderId = order.payment.gatewayOrderId;
    const gwPayId = 'pay_idem_001';

    const webhookBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: gwPayId,
            order_id: gwOrderId,
            amount: Number(item.price_paise) * 2,
          },
        },
      },
    });
    const sig = paymentAdapter.signWebhook(webhookBody);

    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'bad_signature')
      .send(webhookBody)
      .expect(401);

    const first = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(webhookBody)
      .expect(200);

    expect(first.body.alreadyConfirmed).toBe(false);
    expect(first.body.tokenNo).toBe(1);

    const second = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(webhookBody)
      .expect(200);

    expect(second.body.alreadyConfirmed).toBe(true);
    expect(second.body.tokenNo).toBe(1);

    const clientSig = paymentAdapter.signCheckout(gwOrderId, gwPayId);
    const third = await request(app)
      .post('/api/payments/confirm')
      .send({ gatewayOrderId: gwOrderId, gatewayPaymentId: gwPayId, signature: clientSig })
      .expect(200);

    expect(third.body.alreadyConfirmed).toBe(true);

    const couponsCount = await db.query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM coupons');
    const jobsCount = await db.query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM print_jobs');
    expect(Number(couponsCount.rows[0].cnt)).toBe(2);
    expect(Number(jobsCount.rows[0].cnt)).toBe(2);
  });

  it('calculates cart prices from DB ignoring client price tampering and blocks sold-out items', async () => {
    const { app } = createApp({ db, paymentAdapter });
    const menuRes = await db.query<{ id: string; price_paise: number }>(
      'SELECT id, price_paise FROM menu_items ORDER BY name ASC LIMIT 2'
    );
    const [firstItem, secondItem] = menuRes.rows;

    const res = await request(app)
      .post('/api/orders')
      .send({
        studentName: 'Sneaky Student',
        items: [{ menuItemId: firstItem.id, quantity: 3, pricePaise: 1, totalPaise: 3 }],
      })
      .expect(201);

    expect(res.body.order.totalPaise).toBe(Number(firstItem.price_paise) * 3);

    await db.execute('UPDATE menu_items SET is_available = $1 WHERE id = $2', [false, secondItem.id]);

    const soldOutRes = await request(app)
      .post('/api/orders')
      .send({
        studentName: 'Late Student',
        items: [{ menuItemId: secondItem.id, quantity: 1 }],
      })
      .expect(409);

    expect(soldOutRes.body.error).toBe('ITEM_SOLD_OUT');
  });

  it('enforces Zod validation and auth rate limiting', async () => {
    const { app } = createApp({ db, paymentAdapter, authRateLimitMax: 3 });

    await request(app).post('/api/orders').send({ studentName: 'Bad Cart', items: [] }).expect(400);

    for (let i = 0; i < 3; i++) {
      await request(app).post('/api/auth/login').send({ username: 'admin', password: 'wrong' }).expect(401);
    }
    const limited = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'wrong' })
      .expect(429);
    expect(limited.body.error).toBe('RATE_LIMITED');
  });

  it('supports staff-only Cash Order flow atomically creating order, token, 2 coupons, and 2 print jobs', async () => {
    const { app } = createApp({ db, paymentAdapter });
    const menuRes = await db.query<{ id: string; price_paise: number }>(
      'SELECT id, price_paise FROM menu_items ORDER BY name ASC LIMIT 2'
    );
    const [itemA, itemB] = menuRes.rows;

    // Unauthenticated student cannot create a cash order
    await request(app)
      .post('/api/staff/orders/cash')
      .send({ studentName: 'Student', items: [{ menuItemId: itemA.id, quantity: 1 }] })
      .expect(401);

    const staffLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'staff', password: DEFAULT_STAFF_PASSWORD })
      .expect(200);
    const staffToken = staffLogin.body.token as string;

    const cashRes = await request(app)
      .post('/api/staff/orders/cash')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        studentName: 'Walk-in Rahul',
        items: [
          { menuItemId: itemA.id, quantity: 2, pricePaise: 1 },
          { menuItemId: itemB.id, quantity: 1 },
        ],
      })
      .expect(201);

    const order = cashRes.body.order;
    expect(order.status).toBe('PAID');
    expect(order.tokenNo).toBe(1);
    expect(order.totalPaise).toBe(Number(itemA.price_paise) * 2 + Number(itemB.price_paise));
    expect(order.payment.provider).toBe('CASH');
    expect(order.payment.status).toBe('CAPTURED');
    expect(order.coupons.length).toBe(2);
    expect(order.printJobs.length).toBe(2);
  });

  it('refuses to start in production with mock payment, OTP, notification providers or default secrets/passwords', () => {
    const validProdBase = {
      NODE_ENV: 'production',
      PAYMENT_PROVIDER: 'razorpay',
      OTP_PROVIDER: 'webhook',
      NOTIFICATION_PROVIDER: 'webhook',
      JWT_SECRET: 'prod-super-strong-jwt-secret-key-987654',
      QR_HMAC_SECRET: 'prod-super-strong-qr-hmac-secret-987654',
      TENANT_ENCRYPTION_KEY: 'prod-super-strong-tenant-enc-key-987654',
      STAFF_DEFAULT_PASSWORD: 'StrongStaffPassword!2026',
      ADMIN_DEFAULT_PASSWORD: 'StrongAdminPassword!2026',
      SUPER_ADMIN_DEFAULT_PASSWORD: 'StrongSuperAdminPassword!2026',
      PRINT_AGENT_DEFAULT_KEY: 'mf_pa_prod_strong_key_987654',
      RAZORPAY_KEY_ID: 'rzp_live_12345',
      RAZORPAY_KEY_SECRET: 'rzp_live_secret_12345',
      RAZORPAY_WEBHOOK_SECRET: 'rzp_whsec_12345',
    };

    expect(() => loadEnv(validProdBase)).not.toThrow();
    expect(() => loadEnv({ ...validProdBase, TENANT_ENCRYPTION_KEY: '' })).toThrow(/TENANT_ENCRYPTION_KEY/);
    expect(() => loadEnv({ ...validProdBase, PRINT_AGENT_DEFAULT_KEY: 'mf_pa_dev_key_1' })).toThrow(
      /PRINT_AGENT_DEFAULT_KEY/
    );
    expect(() => loadEnv({ ...validProdBase, RAZORPAY_WEBHOOK_SECRET: '' })).toThrow(/RAZORPAY_WEBHOOK_SECRET/);
    expect(() => loadEnv({ ...validProdBase, PAYMENT_PROVIDER: 'mock' })).toThrow(/PAYMENT_PROVIDER=mock/);
    expect(() => loadEnv({ ...validProdBase, OTP_PROVIDER: 'mock' })).toThrow(/OTP_PROVIDER=mock/);
    expect(() => loadEnv({ ...validProdBase, NOTIFICATION_PROVIDER: 'mock' })).toThrow(
      /NOTIFICATION_PROVIDER=mock/
    );
    expect(() => loadEnv({ ...validProdBase, JWT_SECRET: DEFAULT_JWT_SECRET })).toThrow(/JWT_SECRET/);
    expect(() => loadEnv({ ...validProdBase, QR_HMAC_SECRET: DEFAULT_QR_HMAC_SECRET })).toThrow(
      /QR_HMAC_SECRET/
    );
    expect(() => loadEnv({ ...validProdBase, STAFF_DEFAULT_PASSWORD: DEFAULT_STAFF_PASSWORD })).toThrow(
      /STAFF_DEFAULT_PASSWORD/
    );
    expect(() => loadEnv({ ...validProdBase, ADMIN_DEFAULT_PASSWORD: DEFAULT_ADMIN_PASSWORD })).toThrow(
      /ADMIN_DEFAULT_PASSWORD/
    );

    const rzpAdapter = new RazorpayPaymentAdapter({
      keyId: 'rzp_test_123',
      keySecret: 'secret_123',
      webhookSecret: 'whsec_123',
    });
    const prodOtpAdapter = new WebhookOtpAdapter('https://otp.example.test/send');
    const prodNotificationAdapter = new WebhookNotificationAdapter(db, 'https://notify.example.test/send');

    // Also ensure createApp refuses Mock adapters in production and disables /mock-complete
    expect(() =>
      createApp({
        db,
        paymentAdapter,
        otpAdapter: prodOtpAdapter,
        notificationAdapter: prodNotificationAdapter,
        nodeEnv: 'production',
      })
    ).toThrow(/MockPaymentAdapter/);

    expect(() =>
      createApp({
        db,
        paymentAdapter: rzpAdapter,
        notificationAdapter: prodNotificationAdapter,
        nodeEnv: 'production',
      })
    ).toThrow(/MockOtpAdapter/);

    expect(() =>
      createApp({
        db,
        paymentAdapter: rzpAdapter,
        otpAdapter: prodOtpAdapter,
        nodeEnv: 'production',
      })
    ).toThrow(/MockNotificationAdapter/);

    const { app: prodApp } = createApp({
      db,
      paymentAdapter: rzpAdapter,
      otpAdapter: prodOtpAdapter,
      notificationAdapter: prodNotificationAdapter,
      nodeEnv: 'production',
    });
    return request(prodApp)
      .post('/api/payments/mock-complete')
      .send({ gatewayOrderId: 'order_mock_123' })
      .expect(404);
  });

  it('uses bcrypt password hashing, locks out after repeated failures, rotates httpOnly refresh cookies with CSRF, enforces strict CORS, and records audit logs', async () => {
    const { app } = createApp({
      db,
      paymentAdapter,
      authRateLimitMax: 50,
      corsOrigins: ['http://localhost:5173'],
    });

    // 1. Bcrypt hashing
    const hashed = hashPassword('MySecurePass!99');
    expect(hashed.startsWith('$2')).toBe(true);
    expect(verifyPassword('MySecurePass!99', hashed)).toBe(true);
    expect(verifyPassword('WrongPass', hashed)).toBe(false);

    // 2. Strict CORS allowlist rejects unknown origins
    const badCors = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil-attacker.example')
      .expect(403);
    expect(badCors.body.error).toBe('CORS_FORBIDDEN');
    expect(badCors.body.stack).toBeUndefined();

    // 3. Login with cookies, CSRF & refresh token rotation
    const agent = request.agent(app);
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ username: 'admin', password: DEFAULT_ADMIN_PASSWORD })
      .expect(200);
    const csrfToken = loginRes.body.csrfToken as string;
    expect(csrfToken).toBeTruthy();

    // Cookie-authenticated mutating request WITHOUT X-CSRF-Token is rejected
    const menuRes = await db.query<{ id: string }>('SELECT id FROM menu_items LIMIT 1');
    await agent
      .patch(`/api/menu/${menuRes.rows[0].id}`)
      .send({ isAvailable: false })
      .expect(403);

    // With X-CSRF-Token it succeeds
    await agent
      .patch(`/api/menu/${menuRes.rows[0].id}`)
      .set('X-CSRF-Token', csrfToken)
      .send({ isAvailable: false })
      .expect(200);

    // Refresh rotates cookie + returns fresh token
    const refreshRes = await agent
      .post('/api/auth/refresh')
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(200);
    expect(refreshRes.body.token).toBeTruthy();
    const newCsrf = refreshRes.body.csrfToken as string;

    // Logout revokes refresh token
    await agent.post('/api/auth/logout').set('X-CSRF-Token', newCsrf).send({}).expect(200);
    await agent.post('/api/auth/refresh').set('X-CSRF-Token', newCsrf).send({}).expect(401);

    // 4. Login lockout after 5 failed attempts on staff
    for (let i = 0; i < 4; i++) {
      await request(app).post('/api/auth/login').send({ username: 'staff', password: 'wrong' }).expect(401);
    }
    const lockedRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'staff', password: 'wrong' })
      .expect(423);
    expect(lockedRes.body.error).toBe('ACCOUNT_LOCKED');

    // Even the right password is blocked while locked
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'staff', password: DEFAULT_STAFF_PASSWORD })
      .expect(423);

    // 5. Audit logs recorded & readable by Admin (and forbidden for Staff)
    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: DEFAULT_ADMIN_PASSWORD })
      .expect(200);
    const auditRes = await request(app)
      .get('/api/staff/audit-logs')
      .set('Authorization', `Bearer ${adminLogin.body.token}`)
      .expect(200);
    const actions = (auditRes.body.logs as Array<{ action: string }>).map((l) => l.action);
    expect(actions).toContain('AUTH_LOGIN_SUCCESS');
    expect(actions).toContain('AUTH_ACCOUNT_LOCKED');
    expect(actions).toContain('MENU_ITEM_UPDATED');
  });
});
