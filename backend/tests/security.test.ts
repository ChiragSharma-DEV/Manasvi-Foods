import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrintWorker } from '../../print-agent/src/worker.js';
import { MockPrinterDriver } from '../../print-agent/src/drivers/mockDriver.js';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { DbClient } from '../src/db/client.js';
import { MockPaymentAdapter } from '../src/payments/mock.js';
import { realtimeBus } from '../src/utils/events.js';
import { createTestDbContext, TestDbContext } from './testDbHelper.js';

describe('Security & Data Integrity Regression Suite (P0 & P1)', () => {
  let ctx: TestDbContext;
  let db: DbClient;

  beforeEach(async () => {
    ctx = await createTestDbContext('manasvi-sec-');
    db = ctx.db;
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it('AUD-001: blocks unauthenticated order lookup/cancel, cross-student access, and allows access with orderAccessToken', async () => {
    const paymentAdapter = new MockPaymentAdapter();
    const { app } = createApp({ db, paymentAdapter });
    const menuRes = await db.query<{ id: string }>('SELECT id FROM menu_items LIMIT 1');
    const itemId = menuRes.rows[0].id;

    // Student A signs in and places an order
    const otpA = await request(app).post('/api/student/otp/request').send({ phone: '9111111111' }).expect(200);
    const verA = await request(app)
      .post('/api/student/otp/verify')
      .send({ phone: '9111111111', otp: otpA.body.devOtp, name: 'Student A' })
      .expect(200);
    const tokenA = verA.body.token as string;

    const orderA = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ studentName: 'Student A', items: [{ menuItemId: itemId, quantity: 1 }] })
      .expect(201);
    const orderAId = orderA.body.order.id as string;
    const orderAToken = orderA.body.orderAccessToken as string;
    expect(orderAToken).toBeTruthy();

    // Unauthenticated caller cannot read or cancel
    await request(app).get(`/api/orders/${orderAId}`).expect(401);
    await request(app).post(`/api/orders/${orderAId}/cancel`).send({}).expect(401);

    // Student B cannot read or cancel Student A's order
    const otpB = await request(app).post('/api/student/otp/request').send({ phone: '9222222222' }).expect(200);
    const verB = await request(app)
      .post('/api/student/otp/verify')
      .send({ phone: '9222222222', otp: otpB.body.devOtp, name: 'Student B' })
      .expect(200);
    const tokenB = verB.body.token as string;

    await request(app).get(`/api/orders/${orderAId}`).set('Authorization', `Bearer ${tokenB}`).expect(403);
    await request(app)
      .post(`/api/orders/${orderAId}/cancel`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({})
      .expect(403);

    // Guest order cannot be cancelled by Student B without guest orderAccessToken
    const guestOrder = await request(app)
      .post('/api/orders')
      .send({ studentName: 'Guest', items: [{ menuItemId: itemId, quantity: 1 }] })
      .expect(201);
    await request(app)
      .post(`/api/orders/${guestOrder.body.order.id}/cancel`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({})
      .expect(403);

    // Valid X-Order-Token grants read + cancel
    await request(app).get(`/api/orders/${guestOrder.body.order.id}`).set('X-Order-Token', guestOrder.body.orderAccessToken).expect(200);
    await request(app)
      .post(`/api/orders/${guestOrder.body.order.id}/cancel`)
      .set('X-Order-Token', guestOrder.body.orderAccessToken)
      .send({})
      .expect(200);
  });

  it('AUD-002: attaches tenantId to all realtimeBus events', async () => {
    const paymentAdapter = new MockPaymentAdapter();
    const { app } = createApp({ db, paymentAdapter });
    const seen: Array<{ tenantId?: string }> = [];
    const listener = (ev: { tenantId?: string }) => seen.push(ev);
    realtimeBus.on('update', listener);

    try {
      const menuRes = await db.query<{ id: string }>('SELECT id FROM menu_items LIMIT 1');
      await request(app)
        .post('/api/orders')
        .send({ studentName: 'SSE Check', items: [{ menuItemId: menuRes.rows[0].id, quantity: 1 }] })
        .expect(201);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((e) => Boolean(e.tenantId))).toBe(true);
    } finally {
      realtimeBus.off('update', listener);
    }
  });

  it('AUD-003: PrintWorker skips job polling when heartbeat is unauthorized', async () => {
    const store = ctx.createPrintStore();
    const driver = new MockPrinterDriver({ outputDir: './print-output', paperWidth: 80 });
    const claimSpy = vi.spyOn(store, 'claimNextJob');
    const worker = new PrintWorker(store, driver, {
      apiKey: 'invalid-agent-key-999',
      quiet: true,
      pollIntervalMs: 5000,
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 120));
    await worker.stop();
    expect(claimSpy).not.toHaveBeenCalled();
    await store.close();
  });

  it('AUD-004: concurrent late payment confirmations on a cancelled order trigger at most one gateway refund', async () => {
    const paymentAdapter = new MockPaymentAdapter();
    const refundSpy = vi.spyOn(paymentAdapter, 'refundPayment');
    const { app } = createApp({ db, paymentAdapter });

    const menuRes = await db.query<{ id: string }>('SELECT id FROM menu_items LIMIT 1');
    const ordRes = await request(app)
      .post('/api/orders')
      .send({ studentName: 'Late Pay', items: [{ menuItemId: menuRes.rows[0].id, quantity: 1 }] })
      .expect(201);

    await request(app)
      .post(`/api/orders/${ordRes.body.order.id}/cancel`)
      .set('X-Order-Token', ordRes.body.orderAccessToken)
      .send({ reason: 'Timeout' })
      .expect(200);

    const gwOrderId = ordRes.body.order.payment.gatewayOrderId as string;
    await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app).post('/api/payments/mock-complete').send({ gatewayOrderId: gwOrderId })
      )
    );

    expect(refundSpy).toHaveBeenCalledTimes(1);
  });

  it('AUD-007 & AUD-008: concurrent refresh rotation succeeds once and OTP cooldown/lockout works', async () => {
    const paymentAdapter = new MockPaymentAdapter();
    const { app } = createApp({ db, paymentAdapter, authRateLimitMax: 50 });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'staff', password: env.STAFF_DEFAULT_PASSWORD })
      .expect(200);
    const rawCookies = loginRes.headers['set-cookie'] as unknown as string[];
    const cookieHeader = rawCookies.map((c) => c.split(';')[0]).join('; ');
    const csrfCookie = rawCookies.find((c) => c.startsWith('mf_csrf_token='))?.split(';')[0].split('=')[1] ?? '';

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/auth/refresh')
          .set('Cookie', cookieHeader)
          .set('X-CSRF-Token', csrfCookie)
          .send({})
      )
    );
    const successes = results.filter((r) => r.status === 200);
    const failures = results.filter((r) => r.status === 401);
    expect(successes.length).toBe(1);
    expect(failures.length).toBe(4);

    // OTP cooldown check
    await request(app).post('/api/student/otp/request').send({ phone: '9333333333' }).expect(200);
    const cooldownRes = await request(app)
      .post('/api/student/otp/request')
      .send({ phone: '9333333333' })
      .expect(429);
    expect(cooldownRes.body.error).toBe('OTP_COOLDOWN');
  });

  it('AUD-010 & AUD-012: rejects javascript: imageUrl and neutralizes CSV formula injection', async () => {
    const paymentAdapter = new MockPaymentAdapter();
    const { app } = createApp({ db, paymentAdapter });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: env.ADMIN_DEFAULT_PASSWORD })
      .expect(200);
    const adminToken = loginRes.body.token as string;

    // Reject javascript: imageUrl
    await request(app)
      .post('/api/menu')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bad Dish',
        category: 'Snacks',
        pricePaise: 2500,
        imageUrl: 'javascript:alert(1)',
      })
      .expect(400);

    // Create dish with formula-like name, place cash order, export CSV
    const created = await request(app)
      .post('/api/menu')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: '=HYPERLINK("http://evil.example","Click")',
        category: 'Snacks',
        pricePaise: 2500,
        imageUrl: '/images/menu/samosa-plate.png',
      })
      .expect(201);

    await request(app)
      .post('/api/staff/orders/cash')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ studentName: 'CSV Check', items: [{ menuItemId: created.body.item.id, quantity: 1 }] })
      .expect(201);

    const csvRes = await request(app)
      .get('/api/staff/reports/export.csv?range=daily')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(csvRes.text).toContain("'=HYPERLINK");
  });

  it('AUD-001b: isolates student order history from unverified guest phone numbers, rejects query accessToken, and enforces CSRF on cookie-only cancel', async () => {
    const paymentAdapter = new MockPaymentAdapter();
    const { app } = createApp({ db, paymentAdapter });
    const menuRes = await db.query<{ id: string }>('SELECT id FROM menu_items LIMIT 1');
    const itemId = menuRes.rows[0].id;

    // Guest places paid order using victim's phone number
    const guestRes = await request(app)
      .post('/api/orders')
      .send({
        studentName: 'Spoofer',
        studentPhone: '9444444444',
        items: [{ menuItemId: itemId, quantity: 1 }],
      })
      .expect(201);
    const guestOrderId = guestRes.body.order.id as string;
    const guestOrderToken = guestRes.body.orderAccessToken as string;
    const guestCookies = guestRes.headers['set-cookie'] as unknown as string[];
    const guestCookieHeader = guestCookies.map((c) => c.split(';')[0]).join('; ');
    const guestCsrf = guestCookies.find((c) => c.startsWith('mf_csrf_token='))?.split(';')[0].split('=')[1] ?? '';

    await request(app)
      .post('/api/payments/mock-complete')
      .send({ gatewayOrderId: guestRes.body.order.payment.gatewayOrderId })
      .expect(200);

    // Query-string ?accessToken=... must NOT grant order read access
    await request(app)
      .get(`/api/orders/${guestOrderId}?accessToken=${encodeURIComponent(guestOrderToken)}`)
      .expect(401);

    // Victim logs in with phone 9444444444 -> must NOT see unverified guest order
    const otpRes = await request(app)
      .post('/api/student/otp/request')
      .send({ phone: '9444444444' })
      .expect(200);
    const verRes = await request(app)
      .post('/api/student/otp/verify')
      .send({ phone: '9444444444', otp: otpRes.body.devOtp, name: 'Victim' })
      .expect(200);
    const victimOrders = await request(app)
      .get('/api/student/orders')
      .set('Authorization', `Bearer ${verRes.body.token}`)
      .expect(200);
    expect(victimOrders.body.orders.length).toBe(0);

    // Cookie-only cancel without X-CSRF-Token must fail with 403 CSRF_INVALID
    const csrfFail = await request(app)
      .post(`/api/orders/${guestOrderId}/cancel`)
      .set('Cookie', guestCookieHeader)
      .send({ reason: 'CSRF attempt' })
      .expect(403);
    expect(csrfFail.body.error).toBe('CSRF_INVALID');

    // Cookie-only cancel WITH valid X-CSRF-Token succeeds
    await request(app)
      .post(`/api/orders/${guestOrderId}/cancel`)
      .set('Cookie', guestCookieHeader)
      .set('X-CSRF-Token', guestCsrf)
      .send({ reason: 'Valid owner cancel' })
      .expect(200);
  });

  it('AUD-003b: enforces print-agent endpoint auth, cross-tenant isolation, and per-tenant stuck job recovery', async () => {
    const paymentAdapter = new MockPaymentAdapter();
    const { app, tenantService } = createApp({ db, paymentAdapter, rateLimitMax: 1000 });

    const superLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'superadmin', password: env.SUPER_ADMIN_DEFAULT_PASSWORD })
      .expect(200);

    const tenantB = await request(app)
      .post('/api/platform/tenants')
      .set('Authorization', `Bearer ${superLogin.body.token}`)
      .send({
        slug: 'west-canteen',
        name: 'West Canteen',
        ownerUsername: 'west_owner',
        ownerPassword: 'WestOwnerPassword!23',
      })
      .expect(201);
    const tenantBKey = tenantB.body.printAgentKey as string;
    const agentA = await tenantService.createPrintAgent('tenant_manasvi', 'Main Counter', 80);

    // Missing/invalid key rejected
    await request(app).post('/api/print-agent/heartbeat').expect(401);
    await request(app).post('/api/print-agent/jobs/claim').set('X-Print-Agent-Key', 'wrong-key').expect(401);

    // Create a cash order on Tenant B so Tenant B has print jobs
    const westLogin = await request(app)
      .post('/api/auth/login')
      .set('X-Tenant-Slug', 'west-canteen')
      .send({ username: 'west_owner', password: 'WestOwnerPassword!23' })
      .expect(200);
    const westMenu = await request(app)
      .post('/api/menu')
      .set('Authorization', `Bearer ${westLogin.body.token}`)
      .set('X-Tenant-Slug', 'west-canteen')
      .send({ name: 'West Poha', category: 'Snacks', pricePaise: 3000 })
      .expect(201);
    await request(app)
      .post('/api/staff/orders/cash')
      .set('Authorization', `Bearer ${westLogin.body.token}`)
      .set('X-Tenant-Slug', 'west-canteen')
      .send({ studentName: 'West Student', items: [{ menuItemId: westMenu.body.item.id, quantity: 1 }] })
      .expect(201);

    // Tenant A agent cannot claim Tenant B's jobs
    const aClaim = await request(app)
      .post('/api/print-agent/jobs/claim')
      .set('X-Print-Agent-Key', agentA.apiKey)
      .expect(200);
    expect(aClaim.body.job).toBeNull();

    // Tenant B agent claims its job; Tenant A agent cannot mark it done
    const bClaim = await request(app)
      .post('/api/print-agent/jobs/claim')
      .set('X-Print-Agent-Key', tenantBKey)
      .expect(200);
    expect(bClaim.body.job).not.toBeNull();
    const bJobId = bClaim.body.job.id as string;

    await request(app)
      .post(`/api/print-agent/jobs/${bJobId}/done`)
      .set('X-Print-Agent-Key', agentA.apiKey)
      .expect(404);

    // Simulate stale PRINTING job on Tenant B (>60s old) and ensure Tenant A heartbeat doesn't touch it, while Tenant B heartbeat recovers it
    const oldTs = new Date(Date.now() - 120_000).toISOString();
    await db.execute('UPDATE print_jobs SET updated_at = $1 WHERE id = $2', [oldTs, bJobId]);

    await request(app)
      .post('/api/print-agent/heartbeat')
      .set('X-Print-Agent-Key', agentA.apiKey)
      .expect(200);
    const stillPrinting = await db.query<{ status: string }>('SELECT status FROM print_jobs WHERE id = $1', [bJobId]);
    expect(stillPrinting.rows[0].status).toBe('PRINTING');

    await request(app)
      .post('/api/print-agent/heartbeat')
      .set('X-Print-Agent-Key', tenantBKey)
      .expect(200);
    const recovered = await db.query<{ status: string }>('SELECT status FROM print_jobs WHERE id = $1', [bJobId]);
    expect(recovered.rows[0].status).toBe('PENDING');
  });

  it('AUD-008b & AUD-009: persists OTP attempt lockout across failed tries, blocks concurrent OTP bursts, and enforces cookie CSRF', async () => {
    const paymentAdapter = new MockPaymentAdapter();
    const { app } = createApp({ db, paymentAdapter, authRateLimitMax: 100 });

    // Concurrent OTP burst: only 1 succeeds, others get OTP_COOLDOWN
    const otpBurst = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app).post('/api/student/otp/request').send({ phone: '9555555555' })
      )
    );
    expect(otpBurst.filter((r) => r.status === 200).length).toBe(1);
    expect(otpBurst.filter((r) => r.status === 429 && r.body.error === 'OTP_COOLDOWN').length).toBe(4);
    const validOtp = otpBurst.find((r) => r.status === 200)!.body.devOtp as string;

    // 5 wrong OTP attempts must persist and lock the 6th attempt even with valid OTP
    for (let i = 0; i < 5; i++) {
      await request(app)
        .post('/api/student/otp/verify')
        .send({ phone: '9555555555', otp: '000000' })
        .expect(401);
    }
    const lockedRes = await request(app)
      .post('/api/student/otp/verify')
      .send({ phone: '9555555555', otp: validOtp })
      .expect(429);
    expect(lockedRes.body.error).toBe('OTP_MAX_ATTEMPTS');

    // Cookie-authenticated staff POST without CSRF token is rejected
    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: env.ADMIN_DEFAULT_PASSWORD })
      .expect(200);
    const cookies = adminLogin.headers['set-cookie'] as unknown as string[];
    const cookieHeader = cookies.map((c) => c.split(';')[0]).join('; ');
    const csrfToken = cookies.find((c) => c.startsWith('mf_csrf_token='))?.split(';')[0].split('=')[1] ?? '';

    const noCsrf = await request(app)
      .post('/api/menu')
      .set('Cookie', cookieHeader)
      .send({ name: 'No CSRF Dish', category: 'Snacks', pricePaise: 2000 })
      .expect(403);
    expect(noCsrf.body.error).toBe('CSRF_INVALID');

    await request(app)
      .post('/api/menu')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken)
      .send({ name: 'With CSRF Dish', category: 'Snacks', pricePaise: 2000 })
      .expect(201);
  });

  it('AUD-002b: isolates SSE events by tenant and gates print_job.updated to same-tenant staff', async () => {
    const paymentAdapter = new MockPaymentAdapter();
    const { app } = createApp({ db, paymentAdapter, rateLimitMax: 1000 });
    const server = app.listen(0);
    const port = (server.address() as import('node:net').AddressInfo).port;

    const superLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'superadmin', password: env.SUPER_ADMIN_DEFAULT_PASSWORD })
      .expect(200);
    await request(app)
      .post('/api/platform/tenants')
      .set('Authorization', `Bearer ${superLogin.body.token}`)
      .send({
        slug: 'east-canteen',
        name: 'East Canteen',
        ownerUsername: 'east_owner',
        ownerPassword: 'EastOwnerPassword!23',
      })
      .expect(201);

    const staffLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'staff', password: env.STAFF_DEFAULT_PASSWORD })
      .expect(200);
    const staffCookies = (staffLogin.headers['set-cookie'] as unknown as string[])
      .map((c) => c.split(';')[0])
      .join('; ');

    const collectSse = async (headers: Record<string, string>, query = '') => {
      const controller = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/events${query}`, {
        headers,
        signal: controller.signal,
      });
      const reader = res.body!.getReader();
      let buf = '';
      const stop = async () => {
        controller.abort();
        await reader.cancel().catch(() => undefined);
      };
      const pump = (async () => {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += Buffer.from(value).toString('utf8');
          }
        } catch {
          // aborted
        }
      })();
      return { stop, readText: async () => { await stop(); await pump; return buf; } };
    };

    try {
      const publicListener = await collectSse({});
      const staffCookieListener = await collectSse({ Cookie: staffCookies });
      await new Promise((r) => setTimeout(r, 80));

      // Publish cross-tenant event and Tenant A print_job event
      realtimeBus.publish({
        type: 'order.updated',
        tenantId: 'other-tenant-id',
        orderId: 'foreign-order',
        status: 'PAID',
        tokenNo: 99,
        timestamp: new Date().toISOString(),
      });
      realtimeBus.publish({
        type: 'print_job.updated',
        tenantId: 'tenant_manasvi',
        orderId: 'local-order',
        timestamp: new Date().toISOString(),
      });
      realtimeBus.publish({
        type: 'menu.updated',
        tenantId: 'tenant_manasvi',
        timestamp: new Date().toISOString(),
      });

      await new Promise((r) => setTimeout(r, 120));
      const [pubText, staffText] = await Promise.all([
        publicListener.readText(),
        staffCookieListener.readText(),
      ]);

      expect(pubText).not.toContain('foreign-order');
      expect(pubText).not.toContain('print_job.updated');
      expect(pubText).toContain('menu.updated');

      expect(staffText).not.toContain('foreign-order');
      expect(staffText).toContain('print_job.updated');
      expect(staffText).toContain('menu.updated');
    } finally {
      server.close();
    }
  });
});
