import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { DbClient } from '../src/db/client.js';
import { MockPaymentAdapter } from '../src/payments/mock.js';
import { MockPrinterDriver } from '../../print-agent/src/drivers/mockDriver.js';
import { PrintWorker } from '../../print-agent/src/worker.js';
import { createTestDbContext, TestDbContext } from './testDbHelper.js';

describe('E2E: Full Canteen Flow (Menu -> Order -> Mock Payment -> Print PDF/HTML -> Staff Queue -> Collect -> Summary)', () => {
  let ctx: TestDbContext;
  let printDir: string;
  let db: DbClient;
  let paymentAdapter: MockPaymentAdapter;

  beforeEach(async () => {
    ctx = await createTestDbContext('canteen-e2e-');
    db = ctx.db;
    printDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canteen-e2e-prints-'));
    paymentAdapter = new MockPaymentAdapter(env.QR_HMAC_SECRET);
  });

  afterEach(async () => {
    await ctx.cleanup();
    fs.rmSync(printDir, { recursive: true, force: true });
  });

  it('completes the entire student, printer, staff, cash-order, and admin lifecycle', async () => {
    const { app } = createApp({ db, paymentAdapter });

    // 1. Student browses menu
    const menuRes = await request(app).get('/api/menu').expect(200);
    expect(menuRes.body.items.length).toBeGreaterThanOrEqual(5);
    const dosa = menuRes.body.items.find((i: { name: string }) => i.name === 'Masala Dosa');
    const chai = menuRes.body.items.find((i: { name: string }) => i.name === 'Masala Chai');
    expect(dosa).toBeDefined();
    expect(chai).toBeDefined();

    // 2. Student places order
    const orderRes = await request(app)
      .post('/api/orders')
      .send({
        studentName: 'Priya Nair',
        studentPhone: '9876501234',
        items: [
          { menuItemId: dosa.id, quantity: 1 },
          { menuItemId: chai.id, quantity: 2 },
        ],
      })
      .expect(201);

    const orderId = orderRes.body.order.id as string;
    const gwOrderId = orderRes.body.order.payment.gatewayOrderId as string;
    const expectedTotal = dosa.pricePaise + chai.pricePaise * 2;
    expect(orderRes.body.order.totalPaise).toBe(expectedTotal);
    expect(orderRes.body.order.status).toBe('PENDING_PAYMENT');

    // 3. Student completes Mock UPI payment
    const payRes = await request(app)
      .post('/api/payments/mock-complete')
      .send({ gatewayOrderId: gwOrderId })
      .expect(200);

    expect(payRes.body.order.status).toBe('PAID');
    expect(payRes.body.order.tokenNo).toBe(1);
    expect(payRes.body.order.coupons.length).toBe(2);

    const collectCoupon = payRes.body.order.coupons.find((c: { type: string }) => c.type === 'COLLECT');
    const orderCoupon = payRes.body.order.coupons.find((c: { type: string }) => c.type === 'ORDER');
    expect(collectCoupon.qrCode).not.toBe(orderCoupon.qrCode);

    // 4. Print Agent prints both coupons to HTML + PDF via MockPrinterDriver
    const store = ctx.createPrintStore();
    const driver = new MockPrinterDriver({ outputDir: printDir, paperWidth: 80, quiet: true });
    const worker = new PrintWorker(store, driver, { quiet: true });
    try {
      const count = await worker.drainAvailable(10);
      expect(count).toBe(2);
    } finally {
      await store.close();
    }

    const printedFiles = fs.readdirSync(printDir);
    const htmlFiles = printedFiles.filter((f) => f.endsWith('.html'));
    const pdfFiles = printedFiles.filter((f) => f.endsWith('.pdf'));
    expect(htmlFiles.length).toBe(2);
    expect(pdfFiles.length).toBe(2);

    const combinedHtml = htmlFiles.map((f) => fs.readFileSync(path.join(printDir, f), 'utf8')).join('\n');
    expect(combinedHtml).toContain('KITCHEN COPY');
    expect(combinedHtml).toContain('STUDENT COPY');
    expect(combinedHtml).toContain('TOKEN #1');

    for (const pdfFile of pdfFiles) {
      const header = fs.readFileSync(path.join(printDir, pdfFile)).subarray(0, 5).toString('ascii');
      expect(header).toBe('%PDF-');
    }

    // 5. Staff logs in, updates queue PAID -> PREPARING -> READY, verifies QR, and collects
    const staffLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'staff', password: env.STAFF_DEFAULT_PASSWORD })
      .expect(200);
    const staffToken = staffLogin.body.token as string;

    const queueRes = await request(app)
      .get('/api/staff/queue')
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);
    expect(queueRes.body.orders.length).toBe(1);

    await request(app)
      .patch(`/api/staff/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'PREPARING' })
      .expect(200);

    await request(app)
      .patch(`/api/staff/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'READY' })
      .expect(200);

    const verifyRes = await request(app)
      .get(`/api/staff/verify?q=${encodeURIComponent(collectCoupon.qrCode)}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);
    expect(verifyRes.body.order.id).toBe(orderId);
    expect(verifyRes.body.order.status).toBe('READY');

    const collectRes = await request(app)
      .post('/api/staff/collect')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ qrCode: collectCoupon.qrCode })
      .expect(200);
    expect(collectRes.body.order.status).toBe('COLLECTED');

    // 6. Staff creates a Cash Order at the counter (Token #2)
    const cashRes = await request(app)
      .post('/api/staff/orders/cash')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        studentName: 'Cash Counter Student',
        items: [{ menuItemId: dosa.id, quantity: 1 }],
      })
      .expect(201);
    expect(cashRes.body.order.tokenNo).toBe(2);
    expect(cashRes.body.order.status).toBe('PAID');
    expect(cashRes.body.order.coupons.length).toBe(2);

    // 7. Staff checks daily summary (2 orders total)
    const summaryRes = await request(app)
      .get('/api/staff/summary')
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);
    expect(summaryRes.body.summary.totalOrders).toBe(2);
    expect(summaryRes.body.summary.totalRevenuePaise).toBe(expectedTotal + dosa.pricePaise);
    expect(summaryRes.body.summary.printStats.DONE).toBe(2);
    expect(summaryRes.body.summary.printStats.PENDING).toBe(2);

    // 8. Admin logs in and toggles item sold out
    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: env.ADMIN_DEFAULT_PASSWORD })
      .expect(200);
    const adminToken = adminLogin.body.token as string;

    const toggleRes = await request(app)
      .patch(`/api/menu/${chai.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: false })
      .expect(200);
    expect(toggleRes.body.item.isAvailable).toBe(false);
  });
});
