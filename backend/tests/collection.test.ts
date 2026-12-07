import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { DbClient } from '../src/db/client.js';
import { MockPaymentAdapter } from '../src/payments/mock.js';
import { createTestDbContext, TestDbContext } from './testDbHelper.js';

describe('Concurrency: Atomic Order Collection', () => {
  let ctx: TestDbContext;
  let db: DbClient;
  let paymentAdapter: MockPaymentAdapter;

  beforeEach(async () => {
    ctx = await createTestDbContext('canteen-collect-');
    db = ctx.db;
    paymentAdapter = new MockPaymentAdapter('collect-secret');
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it('allows only ONE concurrent collection request to succeed on a READY coupon', async () => {
    const { app, orderService } = createApp({ db, paymentAdapter, rateLimitMax: 500 });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'staff', password: env.STAFF_DEFAULT_PASSWORD })
      .expect(200);
    const staffToken = loginRes.body.token as string;

    const menuRes = await db.query<{ id: string }>('SELECT id FROM menu_items LIMIT 1');
    const created = await orderService.createOrder({
      studentName: 'Collect Racer',
      items: [{ menuItemId: menuRes.rows[0].id, quantity: 1 }],
    });
    const { order: paid } = await orderService.confirmPayment({
      gatewayOrderId: created.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_collect_1',
    });

    const collectCoupon = paid.coupons.find((c) => c.type === 'COLLECT')!;
    const orderCoupon = paid.coupons.find((c) => c.type === 'ORDER')!;

    await request(app)
      .post('/api/staff/collect')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ qrCode: collectCoupon.qrCode })
      .expect(409);

    await orderService.updateOrderStatus(paid.id, 'READY');

    const wrongCouponRes = await request(app)
      .post('/api/staff/collect')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ qrCode: orderCoupon.qrCode })
      .expect(400);
    expect(wrongCouponRes.body.error).toBe('WRONG_COUPON_TYPE');

    const attempts = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(app)
          .post('/api/staff/collect')
          .set('Authorization', `Bearer ${staffToken}`)
          .send({ qrCode: collectCoupon.qrCode })
      )
    );

    const successes = attempts.filter((r) => r.status === 200);
    const conflicts = attempts.filter((r) => r.status === 409);

    expect(successes.length).toBe(1);
    expect(conflicts.length).toBe(19);
    expect(successes[0].body.order.status).toBe('COLLECTED');
    for (const c of conflicts) {
      expect(c.body.error).toBe('ALREADY_COLLECTED');
    }
  });
});
