import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { DbClient } from '../src/db/client.js';
import { MockOtpAdapter } from '../src/notifications/otpAdapter.js';
import { MockPaymentAdapter } from '../src/payments/mock.js';
import { createTestDbContext, TestDbContext } from './testDbHelper.js';

describe('Phase 2: Pickup Slot Race, Stock Race, Refunds/Cancellations, Student OTP, Display Board & Notifications', () => {
  let ctx: TestDbContext;
  let db: DbClient;
  let paymentAdapter: MockPaymentAdapter;
  let otpAdapter: MockOtpAdapter;

  beforeEach(async () => {
    ctx = await createTestDbContext('manasvi-p2-');
    db = ctx.db;
    paymentAdapter = new MockPaymentAdapter('p2-secret');
    otpAdapter = new MockOtpAdapter();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it('enforces pickup slot capacity atomically under concurrent orders (slot-limit race)', async () => {
    const { app, orderService } = createApp({ db, paymentAdapter, rateLimitMax: 1000 });
    const menuRes = await db.query<{ id: string }>('SELECT id FROM menu_items WHERE remaining_stock IS NULL LIMIT 1');
    const itemId = menuRes.rows[0].id;

    const slot = await orderService.createPickupSlot({
      label: 'Test Rush Slot',
      startTime: '11:00',
      endTime: '11:15',
      maxOrders: 2,
    });

    const attempts = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        request(app)
          .post('/api/orders')
          .send({
            studentName: `Slot Racer ${idx + 1}`,
            pickupSlotId: slot.id,
            items: [{ menuItemId: itemId, quantity: 1 }],
          })
      )
    );

    const created = attempts.filter((r) => r.status === 201);
    const full = attempts.filter((r) => r.status === 409);
    expect(created.length).toBe(2);
    expect(full.length).toBe(8);
    for (const r of full) {
      expect(r.body.error).toBe('SLOT_FULL');
    }
  });

  it('decrements menu stock atomically under concurrent orders and auto-marks sold out at zero (stock race)', async () => {
    const { app, menuService } = createApp({ db, paymentAdapter, rateLimitMax: 1000 });
    const limitedItem = await menuService.createItem({
      name: 'Special Thali',
      category: 'Meals',
      pricePaise: 10000,
      dailyStockLimit: 3,
      lowStockThreshold: 2,
    });

    const attempts = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        request(app)
          .post('/api/orders')
          .send({
            studentName: `Stock Racer ${idx + 1}`,
            items: [{ menuItemId: limitedItem.id, quantity: 1 }],
          })
      )
    );

    const created = attempts.filter((r) => r.status === 201);
    const rejected = attempts.filter((r) => r.status === 409);
    expect(created.length).toBe(3);
    expect(rejected.length).toBe(7);

    const updatedItem = await menuService.getItemById(limitedItem.id);
    expect(updatedItem.remainingStock).toBe(0);
    expect(updatedItem.isAvailable).toBe(false);
  });

  it('supports student OTP login, order history, cancellation/refund idempotency, coupon invalidation, display board & READY notifications', async () => {
    const { app, menuService } = createApp({ db, paymentAdapter, otpAdapter });

    // 1. Student OTP login
    const otpReq = await request(app)
      .post('/api/student/otp/request')
      .send({ phone: '9876543210' })
      .expect(200);
    const otpCode = otpReq.body.devOtp as string;
    expect(otpCode).toMatch(/^\d{6}$/);

    const verifyRes = await request(app)
      .post('/api/student/otp/verify')
      .send({ phone: '9876543210', otp: otpCode, name: 'Ananya' })
      .expect(200);
    const studentToken = verifyRes.body.token as string;
    expect(verifyRes.body.student.name).toBe('Ananya');

    // 2. Create limited item + slot, place order as student, pay
    const limited = await menuService.createItem({
      name: 'Poha Bowl',
      category: 'Snacks',
      pricePaise: 3000,
      dailyStockLimit: 5,
    });
    const slotsRes = await request(app).get('/api/slots').expect(200);
    const slotId = slotsRes.body.slots[0].id as string;

    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        studentName: 'Ananya',
        pickupSlotId: slotId,
        items: [{ menuItemId: limited.id, quantity: 2 }],
      })
      .expect(201);
    const orderId = orderRes.body.order.id as string;
    const gwOrderId = orderRes.body.order.payment.gatewayOrderId as string;

    await request(app)
      .post('/api/payments/mock-complete')
      .send({ gatewayOrderId: gwOrderId })
      .expect(200);

    // Check stock decremented to 3
    expect((await menuService.getItemById(limited.id)).remainingStock).toBe(3);

    // Student history shows this order
    const histRes = await request(app)
      .get('/api/student/orders')
      .set('Authorization', `Bearer ${studentToken}`)
      .expect(200);
    expect(histRes.body.orders.length).toBe(1);

    // 3. Student cancels PAID order -> refunded, stock restored to 5, coupons invalidated
    const cancel1 = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ reason: 'Changed mind' })
      .expect(200);
    expect(cancel1.body.alreadyCancelled).toBe(false);
    expect(cancel1.body.order.status).toBe('CANCELLED');
    expect(cancel1.body.order.refundStatus).toBe('REFUNDED');
    expect(cancel1.body.order.coupons.every((c: { invalidatedAt: string | null }) => c.invalidatedAt !== null)).toBe(true);
    expect((await menuService.getItemById(limited.id)).remainingStock).toBe(5);

    // Duplicate cancel is idempotent
    const cancel2 = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({})
      .expect(200);
    expect(cancel2.body.alreadyCancelled).toBe(true);

    // Invalidated QR cannot be collected by staff
    const staffLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'staff', password: env.STAFF_DEFAULT_PASSWORD })
      .expect(200);
    const staffToken = staffLogin.body.token as string;
    const collectQr = cancel1.body.order.coupons.find((c: { type: string }) => c.type === 'COLLECT').qrCode;
    const invRes = await request(app)
      .post('/api/staff/collect')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ qrCode: collectQr })
      .expect(409);
    expect(invRes.body.error).toBe('COUPON_INVALIDATED');

    // 4. New order -> PREPARING (student cancel blocked) -> READY -> Display Board & Notification logged
    const order2 = await request(app)
      .post('/api/orders')
      .send({
        studentName: 'Rohan',
        studentPhone: '9988776655',
        items: [{ menuItemId: limited.id, quantity: 1 }],
      })
      .expect(201);
    await request(app)
      .post('/api/payments/mock-complete')
      .send({ gatewayOrderId: order2.body.order.payment.gatewayOrderId })
      .expect(200);

    await request(app)
      .patch(`/api/staff/orders/${order2.body.order.id}/status`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'PREPARING' })
      .expect(200);

    // Student cannot cancel once PREPARING
    await request(app)
      .post(`/api/orders/${order2.body.order.id}/cancel`)
      .set('X-Order-Token', order2.body.orderAccessToken)
      .send({})
      .expect(409);

    // Display board shows token in nowPreparing
    const disp1 = await request(app).get('/api/display').expect(200);
    expect(disp1.body.nowPreparing.length).toBe(1);
    expect(disp1.body.readyForCollection.length).toBe(0);

    // Mark READY -> triggers notification log & moves to readyForCollection
    await request(app)
      .patch(`/api/staff/orders/${order2.body.order.id}/status`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'READY' })
      .expect(200);

    const disp2 = await request(app).get('/api/display').expect(200);
    expect(disp2.body.readyForCollection.length).toBe(1);

    // Wait briefly for fire-and-forget notification insert
    await new Promise((r) => setTimeout(r, 100));
    const notifRes = await db.query<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM notification_logs WHERE order_id = $1',
      [order2.body.order.id]
    );
    expect(Number(notifRes.rows[0].cnt)).toBe(1);

    // Staff CAN refund a READY order
    const staffCancel = await request(app)
      .post(`/api/staff/orders/${order2.body.order.id}/cancel`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ reason: 'Item unavailable at counter' })
      .expect(200);
    expect(staffCancel.body.order.status).toBe('CANCELLED');
    expect(staffCancel.body.order.refundStatus).toBe('REFUNDED');
  });
});
