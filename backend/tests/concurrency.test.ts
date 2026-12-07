import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { DbClient } from '../src/db/client.js';
import { MockPaymentAdapter } from '../src/payments/mock.js';
import { PrinterDriver } from '../../print-agent/src/drivers/printerDriver.js';
import { CouponPrintPayload } from '../../print-agent/src/escpos.js';
import { PrintWorker } from '../../print-agent/src/worker.js';
import { createTestDbContext, TestDbContext } from './testDbHelper.js';

class RecordingPrinterDriver implements PrinterDriver {
  readonly driverName = 'recording-mock';
  readonly printedJobs: Array<{ jobId: string; payload: CouponPrintPayload }> = [];

  async printCoupon(jobId: string, payload: CouponPrintPayload): Promise<void> {
    this.printedJobs.push({ jobId, payload });
  }
}

class FlakyPrinterDriver implements PrinterDriver {
  readonly driverName = 'flaky-mock';
  private failuresRemaining: number;
  readonly printedJobIds: string[] = [];

  constructor(failuresBeforeSuccess: number) {
    this.failuresRemaining = failuresBeforeSuccess;
  }

  async printCoupon(jobId: string): Promise<void> {
    if (this.failuresRemaining > 0) {
      this.failuresRemaining--;
      throw new Error('Printer offline: ECONNREFUSED 192.168.1.200:9100');
    }
    this.printedJobIds.push(jobId);
  }
}

describe('Concurrency: 300 Simultaneous Payment Confirmations + 60 Duplicate Webhooks + Print Queue', () => {
  let ctx: TestDbContext;
  let db: DbClient;
  let paymentAdapter: MockPaymentAdapter;

  beforeEach(async () => {
    ctx = await createTestDbContext('canteen-conc-');
    db = ctx.db;
    paymentAdapter = new MockPaymentAdapter('conc-secret');
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it('handles 300 simultaneous payment confirmations + 60 duplicate webhooks with zero duplicate tokens/coupons/prints', async () => {
    const { app, orderService } = createApp({ db, paymentAdapter, rateLimitMax: 5000 });
    const menuRes = await db.query<{ id: string; price_paise: number }>(
      'SELECT id, price_paise FROM menu_items LIMIT 1'
    );
    const menuItem = menuRes.rows[0];

    const N = 300;
    const DUP = 60;

    // Create 300 pending orders in batches of 50 to avoid overwhelming HTTP/pool setup before the burst
    const orders = [];
    for (let offset = 0; offset < N; offset += 50) {
      const batch = await Promise.all(
        Array.from({ length: 50 }, (_, idx) =>
          orderService.createOrder({
            studentName: `Student ${offset + idx + 1}`,
            items: [{ menuItemId: menuItem.id, quantity: 1 }],
          })
        )
      );
      orders.push(...batch);
    }

    const webhookRequests = orders.map((ord, idx) => {
      const body = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: `pay_conc_${idx + 1}`,
              order_id: ord.payment!.gatewayOrderId,
              amount: Number(menuItem.price_paise),
            },
          },
        },
      });
      return {
        body,
        sig: paymentAdapter.signWebhook(body),
      };
    });

    const duplicateRequests = webhookRequests.slice(0, DUP);
    const allRequests = [...webhookRequests, ...duplicateRequests];

    // Fire all 360 webhook confirmations simultaneously!
    const responses = await Promise.all(
      allRequests.map((reqItem) =>
        request(app)
          .post('/api/payments/webhook')
          .set('Content-Type', 'application/json')
          .set('x-razorpay-signature', reqItem.sig)
          .send(reqItem.body)
      )
    );

    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
    }

    const paidOrdersRes = await db.query<{ id: string; token_no: number; status: string }>(
      "SELECT id, token_no, status FROM orders WHERE status = 'PAID' ORDER BY token_no ASC"
    );
    expect(paidOrdersRes.rowCount).toBe(N);

    const tokenSet = new Set(paidOrdersRes.rows.map((r) => Number(r.token_no)));
    expect(tokenSet.size).toBe(N);
    for (let t = 1; t <= N; t++) {
      expect(tokenSet.has(t)).toBe(true);
    }

    const payRes = await db.query<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM payments WHERE status = 'CAPTURED'"
    );
    expect(Number(payRes.rows[0].cnt)).toBe(N);

    const couponsRes = await db.query<{ order_id: string; type: string; qr_code: string }>(
      'SELECT order_id, type, qr_code FROM coupons'
    );
    expect(couponsRes.rowCount).toBe(N * 2);
    const qrSet = new Set(couponsRes.rows.map((c) => c.qr_code));
    expect(qrSet.size).toBe(N * 2);

    // Drain all 600 print jobs via the PrintWorker (FOR UPDATE SKIP LOCKED on Postgres)
    const store = ctx.createPrintStore();
    const driver = new RecordingPrinterDriver();
    const worker = new PrintWorker(store, driver, { quiet: true });
    try {
      const processed = await worker.drainAvailable(1000);
      expect(processed).toBe(N * 2);
      expect(driver.printedJobs.length).toBe(N * 2);

      const printedIds = new Set(driver.printedJobs.map((j) => j.jobId));
      expect(printedIds.size).toBe(N * 2);

      const doneRes = await db.query<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM print_jobs WHERE status = 'DONE'"
      );
      expect(Number(doneRes.rows[0].cnt)).toBe(N * 2);
    } finally {
      await store.close();
    }
  });

  it('retries print jobs with backoff when printer is offline and marks FAILED after max attempts', async () => {
    const { orderService } = createApp({ db, paymentAdapter });
    const menuRes = await db.query<{ id: string }>('SELECT id FROM menu_items LIMIT 1');
    const order = await orderService.createOrder({
      studentName: 'Retry Test',
      items: [{ menuItemId: menuRes.rows[0].id, quantity: 1 }],
    });
    await orderService.confirmPayment({
      gatewayOrderId: order.payment!.gatewayOrderId,
      gatewayPaymentId: 'pay_retry_1',
    });

    const store = ctx.createPrintStore();
    try {
      const flaky = new FlakyPrinterDriver(2);
      const worker = new PrintWorker(store, flaky, { baseBackoffMs: 10, quiet: true });

      await worker.processOneJob();
      await new Promise((r) => setTimeout(r, 40));
      await worker.processOneJob();

      await new Promise((r) => setTimeout(r, 60));
      await worker.drainAvailable(20);

      expect(flaky.printedJobIds.length).toBe(2);
      const doneRes = await db.query<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM print_jobs WHERE status = 'DONE'"
      );
      expect(Number(doneRes.rows[0].cnt)).toBe(2);

      const alwaysOffline = new FlakyPrinterDriver(999);
      const failWorker = new PrintWorker(store, alwaysOffline, { baseBackoffMs: 5, quiet: true });
      const newOrder = await orderService.createOrder({
        studentName: 'Offline Test',
        items: [{ menuItemId: menuRes.rows[0].id, quantity: 1 }],
      });
      await orderService.confirmPayment({
        gatewayOrderId: newOrder.payment!.gatewayOrderId,
        gatewayPaymentId: 'pay_offline_1',
      });

      for (let round = 0; round < 12; round++) {
        await failWorker.drainAvailable(10);
        await new Promise((r) => setTimeout(r, 90));
      }

      const failedRes = await db.query<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM print_jobs WHERE order_id = $1 AND status = 'FAILED'",
        [newOrder.id]
      );
      expect(Number(failedRes.rows[0].cnt)).toBe(2);
    } finally {
      await store.close();
    }
  });
});
