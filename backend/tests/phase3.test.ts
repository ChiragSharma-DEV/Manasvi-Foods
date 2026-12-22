import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { DbClient } from '../src/db/client.js';
import { DEFAULT_TENANT_ID } from '../src/db/migrations/001_saas_multitenant.js';
import { MockPaymentAdapter } from '../src/payments/mock.js';
import { createTestDbContext, TestDbContext } from './testDbHelper.js';

describe('Phase 3: Multi-Tenancy, RLS Isolation, 4-Tier RBAC, Encrypted Keys, GST Reports, Analytics, Print Agents & Observability', () => {
  let ctx: TestDbContext;
  let db: DbClient;
  let paymentAdapter: MockPaymentAdapter;

  beforeEach(async () => {
    ctx = await createTestDbContext('manasvi-p3-');
    db = ctx.db;
    paymentAdapter = new MockPaymentAdapter('p3-secret');
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it('isolates Tenant A and Tenant B data (queries + Postgres RLS) with independent daily token counters and per-tenant print agents', async () => {
    const { app } = createApp({ db, paymentAdapter, rateLimitMax: 1000 });

    // 1. SUPER_ADMIN creates Tenant B
    const superLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'superadmin', password: env.SUPER_ADMIN_DEFAULT_PASSWORD })
      .expect(200);
    const superToken = superLogin.body.token as string;

    const tenantBRes = await request(app)
      .post('/api/platform/tenants')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        slug: 'south-canteen',
        name: 'South Campus Canteen',
        gstNumber: '27AABCS1234F1Z5',
        gstRateBps: 500,
        ownerUsername: 'south_owner',
        ownerPassword: 'SouthOwnerPassword!23',
      })
      .expect(201);

    const tenantBId = tenantBRes.body.tenant.id as string;
    const tenantBAgentKey = tenantBRes.body.printAgentKey as string;
    expect(tenantBRes.body.tenant.slug).toBe('south-canteen');

    // 2. Owner of Tenant B logs in using X-Tenant-Slug
    const bOwnerLogin = await request(app)
      .post('/api/auth/login')
      .set('X-Tenant-Slug', 'south-canteen')
      .send({ username: 'south_owner', password: 'SouthOwnerPassword!23' })
      .expect(200);
    const bToken = bOwnerLogin.body.token as string;

    // Cross-tenant token use is blocked
    await request(app)
      .get('/api/staff/queue')
      .set('Authorization', `Bearer ${bToken}`)
      .set('X-Tenant-Slug', 'manasvi-foods')
      .expect(403);

    // 3. Tenant B creates a menu item (₹100.00) and places an order with 5% GST -> total ₹105.00
    const bMenuRes = await request(app)
      .post('/api/menu')
      .set('Authorization', `Bearer ${bToken}`)
      .set('X-Tenant-Slug', 'south-canteen')
      .send({
        name: 'Special Meal',
        category: 'Meals',
        pricePaise: 10000,
      })
      .expect(201);

    const bOrderRes = await request(app)
      .post('/api/orders')
      .set('X-Tenant-Slug', 'south-canteen')
      .send({
        studentName: 'Vikram',
        items: [{ menuItemId: bMenuRes.body.item.id, quantity: 1 }],
      })
      .expect(201);
    expect(bOrderRes.body.order.subtotalPaise).toBe(10000);
    expect(bOrderRes.body.order.taxPaise).toBe(500);
    expect(bOrderRes.body.order.cgstPaise).toBe(250);
    expect(bOrderRes.body.order.sgstPaise).toBe(250);
    expect(bOrderRes.body.order.totalPaise).toBe(10500);

    const bPaid = await request(app)
      .post('/api/payments/mock-complete')
      .send({ gatewayOrderId: bOrderRes.body.order.payment.gatewayOrderId })
      .expect(200);
    expect(bPaid.body.order.tokenNo).toBe(1);

    // 4. Tenant A places an order -> also gets Token #1 (per-tenant counter!)
    const aMenuRes = await request(app).get('/api/menu').expect(200);
    const aOrderRes = await request(app)
      .post('/api/orders')
      .send({
        studentName: 'Aarav',
        items: [{ menuItemId: aMenuRes.body.items[0].id, quantity: 1 }],
      })
      .expect(201);
    const aPaid = await request(app)
      .post('/api/payments/mock-complete')
      .send({ gatewayOrderId: aOrderRes.body.order.payment.gatewayOrderId })
      .expect(200);
    expect(aPaid.body.order.tokenNo).toBe(1);

    // 5. Tenant A cannot read Tenant B's order or menu (unauthenticated returns 401; Tenant A staff returns 404)
    await request(app).get(`/api/orders/${bOrderRes.body.order.id}`).expect(401);
    const aStaffLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'staff', password: env.STAFF_DEFAULT_PASSWORD })
      .expect(200);
    await request(app)
      .get(`/api/orders/${bOrderRes.body.order.id}`)
      .set('Authorization', `Bearer ${aStaffLogin.body.token}`)
      .expect(404);
    const aQueue = await request(app)
      .get('/api/staff/queue')
      .set('Authorization', `Bearer ${aStaffLogin.body.token}`)
      .expect(200);
    expect(aQueue.body.orders.length).toBe(1);
    expect(aQueue.body.orders[0].id).toBe(aOrderRes.body.order.id);

    // 6. Verify PostgreSQL Row-Level Security filters even unfiltered queries inside withTenantTransaction
    if (ctx.dialect === 'postgres') {
      const rlsOrdersB = await db.withTenantTransaction(tenantBId, (tx) =>
        tx.query<{ id: string }>('SELECT id FROM orders')
      );
      expect(rlsOrdersB.rows.map((r) => r.id)).toEqual([bOrderRes.body.order.id]);

      const rlsOrdersA = await db.withTenantTransaction(DEFAULT_TENANT_ID, (tx) =>
        tx.query<{ id: string }>('SELECT id FROM orders')
      );
      expect(rlsOrdersA.rows.map((r) => r.id)).toEqual([aOrderRes.body.order.id]);
    }

    // 7. Per-tenant Print Agent API key claims ONLY Tenant B's print jobs and updates heartbeat
    await request(app)
      .post('/api/print-agent/heartbeat')
      .set('X-Print-Agent-Key', tenantBAgentKey)
      .send({ status: 'ONLINE' })
      .expect(200);

    const agentStatus = await request(app)
      .get('/api/staff/print-agent-status')
      .set('Authorization', `Bearer ${bToken}`)
      .set('X-Tenant-Slug', 'south-canteen')
      .expect(200);
    expect(agentStatus.body.online).toBe(true);

    const claim1 = await request(app)
      .post('/api/print-agent/jobs/claim')
      .set('X-Print-Agent-Key', tenantBAgentKey)
      .expect(200);
    expect(claim1.body.job.tenant_id).toBe(tenantBId);
    await request(app)
      .post(`/api/print-agent/jobs/${claim1.body.job.id}/done`)
      .set('X-Print-Agent-Key', tenantBAgentKey)
      .expect(200);
  });

  it('enforces 4-tier RBAC, encrypts tenant payment keys at rest, and serves GST reports, CSV, analytics & observability endpoints', async () => {
    const { app } = createApp({ db, paymentAdapter });

    const [staffRes, mgrRes, ownerRes] = await Promise.all([
      request(app).post('/api/auth/login').send({ username: 'staff', password: env.STAFF_DEFAULT_PASSWORD }),
      request(app).post('/api/auth/login').send({ username: 'manager', password: env.ADMIN_DEFAULT_PASSWORD }),
      request(app).post('/api/auth/login').send({ username: 'admin', password: env.ADMIN_DEFAULT_PASSWORD }),
    ]);

    const staffToken = staffRes.body.token as string;
    const mgrToken = mgrRes.body.token as string;
    const ownerToken = ownerRes.body.token as string;

    // RBAC checks
    await request(app).get('/api/staff/analytics').set('Authorization', `Bearer ${staffToken}`).expect(403);
    await request(app).get('/api/staff/analytics').set('Authorization', `Bearer ${mgrToken}`).expect(200);
    await request(app)
      .patch('/api/tenant/settings')
      .set('Authorization', `Bearer ${mgrToken}`)
      .send({ gstRateBps: 500 })
      .expect(403);

    // Owner updates payment keys -> encrypted at rest
    const settingsRes = await request(app)
      .patch('/api/tenant/settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        gstNumber: '27MANASVI1234Z1',
        gstRateBps: 500,
        paymentKeys: {
          keyId: 'rzp_test_manasvi_01',
          keySecret: 'super_secret_rzp_key_value',
          webhookSecret: 'super_secret_wh_value',
        },
      })
      .expect(200);
    expect(settingsRes.body.tenant.hasPaymentKeys).toBe(true);
    expect(settingsRes.body.tenant.paymentKeyIdMasked).toBe('rzp_test****');

    const rawRow = await db.query<{ payment_config_encrypted: string }>(
      'SELECT payment_config_encrypted FROM tenants WHERE id = $1',
      [DEFAULT_TENANT_ID]
    );
    expect(rawRow.rows[0].payment_config_encrypted).not.toContain('super_secret_rzp_key_value');

    // Create a cash order to populate analytics + CSV report
    const menuRes = await request(app).get('/api/menu').expect(200);
    await request(app)
      .post('/api/staff/orders/cash')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        studentName: 'Report Student',
        items: [{ menuItemId: menuRes.body.items[0].id, quantity: 2 }],
      })
      .expect(201);

    const reportRes = await request(app)
      .get('/api/staff/reports?range=daily')
      .set('Authorization', `Bearer ${mgrToken}`)
      .expect(200);
    expect(reportRes.body.report.totalOrders).toBe(1);
    expect(reportRes.body.report.taxCollectedPaise).toBeGreaterThan(0);

    const csvRes = await request(app)
      .get('/api/staff/reports/export.csv?range=daily')
      .set('Authorization', `Bearer ${mgrToken}`)
      .expect(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('PaymentSplit,CASH,1');

    const analyticsRes = await request(app)
      .get('/api/staff/analytics')
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(analyticsRes.body.analytics.todayOrders).toBe(1);

    // Observability endpoints
    await request(app).get('/healthz').expect(200);
    await request(app).get('/readyz').expect(200);
    const metricsText = await request(app).get('/metrics').expect(200);
    expect(metricsText.text).toContain('mf_orders_confirmed_total 1');
  });
});
