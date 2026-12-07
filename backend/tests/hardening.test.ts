import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { DEFAULT_TENANT_ID } from '../src/db/migrations/001_saas_multitenant.js';
import { DbClient } from '../src/db/client.js';
import { MockPaymentAdapter } from '../src/payments/mock.js';
import { buildAsciiReceipt, buildEscPosBuffer } from '../../print-agent/src/escpos.js';
import { MockPrinterDriver } from '../../print-agent/src/drivers/mockDriver.js';
import { createTestDbContext, TestDbContext } from './testDbHelper.js';

describe('Hardening: Late/Sold-Out Auto-Refunds, Tenant Timezone (IST vs UTC), Thermal ASCII Coupons', () => {
  let ctx: TestDbContext;
  let db: DbClient;
  let paymentAdapter: MockPaymentAdapter;

  beforeEach(async () => {
    ctx = await createTestDbContext('canteen-hardening-');
    db = ctx.db;
    paymentAdapter = new MockPaymentAdapter('test-secret-key');
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it('triggers idempotent auto-refund + audit log when payment webhook arrives after order expired or cancelled', async () => {
    const refundSpy = vi.spyOn(paymentAdapter, 'refundPayment');
    const { app, orderService, auditService } = createApp({ db, paymentAdapter });

    const menuRes = await db.query<{ id: string; price_paise: number }>(
      'SELECT id, price_paise FROM menu_items WHERE tenant_id = $1 LIMIT 1',
      [DEFAULT_TENANT_ID]
    );
    const item = menuRes.rows[0];
    await db.execute('UPDATE menu_items SET remaining_stock = 5, is_available = $1 WHERE id = $2', [
      true,
      item.id,
    ]);

    const order = await orderService.createOrder({
      studentName: 'Expired Order Student',
      items: [{ menuItemId: item.id, quantity: 2 }],
    });

    // Expire pending orders (releases reserved stock and moves order to CANCELLED)
    const expiredCount = await orderService.expirePendingOrders(0, DEFAULT_TENANT_ID);
    expect(expiredCount).toBe(1);

    const stockAfterExpire = await db.query<{ remaining_stock: number }>(
      'SELECT remaining_stock FROM menu_items WHERE id = $1',
      [item.id]
    );
    expect(Number(stockAfterExpire.rows[0].remaining_stock)).toBe(5);

    const webhookBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_late_001',
            order_id: order.payment!.gatewayOrderId,
            amount: Number(item.price_paise) * 2,
          },
        },
      },
    });
    const sig = paymentAdapter.signWebhook(webhookBody);

    // Late webhook arrives -> must trigger automatic refund & audit log
    const res1 = await request(app)
      .post('/api/payments/webhook')
      .set('x-razorpay-signature', sig)
      .set('Content-Type', 'application/json')
      .send(webhookBody)
      .expect(200);

    expect(res1.body.alreadyConfirmed).toBe(false);
    expect(res1.body.tokenNo).toBeNull();
    expect(refundSpy).toHaveBeenCalledTimes(1);

    const afterLateOrder = await orderService.getOrderById(order.id, false, DEFAULT_TENANT_ID);
    expect(afterLateOrder.status).toBe('CANCELLED');
    expect(afterLateOrder.refundStatus).toBe('REFUNDED');
    expect(afterLateOrder.coupons).toHaveLength(0);

    // Duplicate late webhook -> idempotent, does NOT call refundPayment a second time
    const res2 = await request(app)
      .post('/api/payments/webhook')
      .set('x-razorpay-signature', sig)
      .set('Content-Type', 'application/json')
      .send(webhookBody)
      .expect(200);

    expect(res2.body.alreadyConfirmed).toBe(true);
    expect(refundSpy).toHaveBeenCalledTimes(1);

    const { logs } = await auditService.listLogs(DEFAULT_TENANT_ID, { limit: 20 });
    const lateRefundLog = logs.find(
      (l) => l.action === 'PAYMENT_LATE_AUTO_REFUND' && l.entityId === order.id
    );
    expect(lateRefundLog).toBeDefined();
    expect(lateRefundLog?.actorRole).toBe('SYSTEM');
  });

  it('triggers idempotent auto-refund + audit log when item sells out before payment capture, while letting valid last-unit orders succeed', async () => {
    const refundSpy = vi.spyOn(paymentAdapter, 'refundPayment');
    const { orderService, menuService, auditService } = createApp({ db, paymentAdapter });

    const menuRes = await db.query<{ id: string }>(
      'SELECT id FROM menu_items WHERE tenant_id = $1 ORDER BY category ASC, name ASC LIMIT 2',
      [DEFAULT_TENANT_ID]
    );
    const soldOutItemId = menuRes.rows[0].id;
    const lastUnitItemId = menuRes.rows[1].id;

    // 1. Valid last-unit order: student reserves the final unit (remaining_stock becomes 0, is_available becomes false)
    await db.execute(
      'UPDATE menu_items SET remaining_stock = 1, is_available = $1, manually_unavailable = $2 WHERE id = $3',
      [true, false, lastUnitItemId]
    );
    const validLastOrder = await orderService.createOrder({
      studentName: 'Lucky Last Student',
      items: [{ menuItemId: lastUnitItemId, quantity: 1 }],
    });
    const validConfirmed = await orderService.confirmPayment({
      gatewayOrderId: validLastOrder.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_last_unit_ok',
    });
    expect(validConfirmed.order.status).toBe('PAID');
    expect(validConfirmed.order.tokenNo).toBe(1);

    // 2. Item manually marked sold out by kitchen while student payment is in flight
    const pendingOrder = await orderService.createOrder({
      studentName: 'Sold Out While Paying',
      items: [{ menuItemId: soldOutItemId, quantity: 1 }],
    });
    await menuService.updateItem(soldOutItemId, { isAvailable: false }, DEFAULT_TENANT_ID);

    const soldOutRes1 = await orderService.confirmPayment({
      gatewayOrderId: pendingOrder.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_sold_out_001',
    });
    expect(soldOutRes1.order.status).toBe('CANCELLED');
    expect(soldOutRes1.order.refundStatus).toBe('REFUNDED');
    expect(soldOutRes1.order.cancelReason).toMatch(/sold out/i);
    expect(refundSpy).toHaveBeenCalledTimes(1);

    // Duplicate confirmation on same sold-out payment is idempotent
    const soldOutRes2 = await orderService.confirmPayment({
      gatewayOrderId: pendingOrder.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_sold_out_001',
    });
    expect(soldOutRes2.alreadyConfirmed).toBe(true);
    expect(refundSpy).toHaveBeenCalledTimes(1);

    // 3. Unreserved pending order where remaining stock was taken by someone else in the meantime
    await db.execute(
      'UPDATE menu_items SET remaining_stock = 2, is_available = $1, manually_unavailable = $2 WHERE id = $3',
      [true, false, soldOutItemId]
    );
    const raceOrder = await orderService.createOrder({
      studentName: 'Stock Race Victim',
      items: [{ menuItemId: soldOutItemId, quantity: 2 }],
    });
    // Simulate reservation released and another buyer exhausting stock before capture
    await db.execute('UPDATE orders SET stock_reserved = $1 WHERE id = $2', [false, raceOrder.id]);
    await db.execute(
      'UPDATE menu_items SET remaining_stock = 0, is_available = $1 WHERE id = $2',
      [false, soldOutItemId]
    );

    const raceRes = await orderService.confirmPayment({
      gatewayOrderId: raceOrder.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_sold_out_002',
    });
    expect(raceRes.order.status).toBe('CANCELLED');
    expect(raceRes.order.refundStatus).toBe('REFUNDED');
    expect(refundSpy).toHaveBeenCalledTimes(2);

    const { logs } = await auditService.listLogs(DEFAULT_TENANT_ID, { limit: 30 });
    const soldOutLogs = logs.filter((l) => l.action === 'PAYMENT_SOLD_OUT_AUTO_REFUND');
    expect(soldOutLogs.length).toBe(2);
  });

  it('uses tenant timezone (Asia/Kolkata) for token_date and all today queries even when server runs in UTC around 00:00-05:30 IST', async () => {
    // 2026-12-05T20:00:00.000Z in UTC is still 2026-12-05 in UTC,
    // but 2026-12-06 01:30:00 IST (+05:30) in Asia/Kolkata!
    const utcNightStillPrevDay = new Date('2026-12-05T20:00:00.000Z');

    const { orderService } = createApp({
      db,
      paymentAdapter,
      nowFn: () => utcNightStillPrevDay,
    });

    const menuRes = await db.query<{ id: string }>(
      'SELECT id FROM menu_items WHERE tenant_id = $1 LIMIT 1',
      [DEFAULT_TENANT_ID]
    );
    const itemId = menuRes.rows[0].id;

    const order = await orderService.createOrder({
      studentName: 'IST Midnight Student',
      items: [{ menuItemId: itemId, quantity: 1 }],
    });
    const confirmed = await orderService.confirmPayment({
      gatewayOrderId: order.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_ist_midnight_1',
    });

    expect(confirmed.order.tokenDate).toBe('2026-12-06');

    const board = await orderService.getPublicDisplayBoard(undefined, DEFAULT_TENANT_ID);
    expect(board.tokenDate).toBe('2026-12-06');
    expect(board.nowPreparing.some((o) => o.tokenNo === confirmed.order.tokenNo)).toBe(true);

    const staffQueue = await orderService.listStaffQueue(undefined, DEFAULT_TENANT_ID);
    expect(staffQueue.some((o) => o.id === confirmed.order.id)).toBe(true);

    const summary = await orderService.getDailySummary(undefined, DEFAULT_TENANT_ID);
    expect(summary.date).toBe('2026-12-06');
    expect(summary.totalOrders).toBe(1);

    const slots = await orderService.listPickupSlots(undefined, DEFAULT_TENANT_ID);
    expect(slots.length).toBeGreaterThan(0);
    expect(slots[0].slotDate).toBe('2026-12-06');
  });

  it('never prints non-Latin text on thermal coupons even when UI or input names contain Hindi', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manasvi-coupon-latin-'));
    try {
      const driver = new MockPrinterDriver({ outputDir: tmpDir, paperWidth: 58, quiet: true });
      const payload = {
        canteenName: 'Manasvi Foods (मनस्वी फूड्स)',
        gstNumber: '27AABCM1234F1Z5',
        couponType: 'ORDER' as const,
        copyLabel: 'KITCHEN COPY' as const,
        orderId: '11111111-1111-1111-1111-111111111111',
        tokenDate: '2026-12-06',
        tokenNo: 42,
        qrCode: 'MF:42:ORDER:SIG',
        studentName: 'राहुल शर्मा Rahul',
        pickupSlotLabel: '10:30-10:45 Break',
        items: [
          {
            name: 'Masala Dosa (मसाला डोसा)',
            quantity: 2,
            unitPricePaise: 6000,
            lineTotalPaise: 12000,
          },
          {
            name: 'चाय',
            quantity: 1,
            unitPricePaise: 1500,
            lineTotalPaise: 1500,
          },
        ],
        totalPaise: 13500,
        orderTime: '2026-12-06T05:00:00.000Z',
      };

      const ascii58 = buildAsciiReceipt(payload, 58);
      const escposBuf = buildEscPosBuffer(payload, 58);
      await driver.printCoupon('job-hindi-test-1', payload);

      // Must contain pure printable ASCII/control bytes (no Devanagari U+0900-U+097F or non-Latin text)
      expect(/[\u0900-\u097f]/.test(ascii58)).toBe(false);
      const hasNonAsciiAscii = Array.from(ascii58).some((ch) => {
        const c = ch.charCodeAt(0);
        return c !== 9 && c !== 10 && c !== 13 && (c < 32 || c > 126);
      });
      expect(hasNonAsciiAscii).toBe(false);
      expect(ascii58).toContain('MANASVI FOODS');
      expect(ascii58).toContain('KITCHEN COPY');
      expect(ascii58).toContain('Rahul');
      expect(ascii58).toContain('Masala Dosa');

      // ESC/POS raw buffer must not contain UTF-8 bytes >= 0x80
      const hasHighByte = escposBuf.some((b) => b >= 0x80);
      expect(hasHighByte).toBe(false);

      const files = fs.readdirSync(tmpDir);
      const htmlFile = files.find((f) => f.endsWith('.html'));
      expect(htmlFile).toBeTruthy();
      const htmlContent = fs.readFileSync(path.join(tmpDir, htmlFile!), 'utf8');
      expect(/[\u0900-\u097f]/.test(htmlContent)).toBe(false);
      expect(htmlContent).toContain('KITCHEN COPY');
      expect(htmlContent).toContain('MANASVI FOODS');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
