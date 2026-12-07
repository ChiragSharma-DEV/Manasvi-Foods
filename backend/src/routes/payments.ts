import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../middleware/error.js';
import { MockPaymentAdapter, PaymentAdapter } from '../payments/index.js';
import { OrderService } from '../services/orderService.js';

const ConfirmPaymentSchema = z.object({
  gatewayOrderId: z.string().trim().min(3).max(128),
  gatewayPaymentId: z.string().trim().min(3).max(128),
  signature: z.string().trim().min(6).max(256),
});

const MockPaySchema = z.object({
  gatewayOrderId: z.string().trim().min(3).max(128),
});

import { env } from '../config/env.js';

export function createPaymentsRouter(
  orderService: OrderService,
  paymentAdapter: PaymentAdapter,
  nodeEnv = env.NODE_ENV
): Router {
  const router = Router();

  router.post('/confirm', express.json({ limit: '64kb' }), async (req, res, next) => {
    try {
      const body = ConfirmPaymentSchema.parse(req.body);
      const isValid = paymentAdapter.verifyClientPayment(body);
      if (!isValid) {
        throw new AppError(400, 'INVALID_SIGNATURE', 'Payment signature verification failed');
      }

      const result = await orderService.confirmPayment({
        gatewayOrderId: body.gatewayOrderId,
        gatewayPaymentId: body.gatewayPaymentId,
      });

      res.json({
        order: result.order,
        alreadyConfirmed: result.alreadyConfirmed,
      });
    } catch (err) {
      next(err);
    }
  });

  // Convenience endpoint for MOCK mode UI checkout simulation (disabled in production)
  if (nodeEnv !== 'production') {
    router.post('/mock-complete', express.json({ limit: '32kb' }), async (req, res, next) => {
      try {
        if (!(paymentAdapter instanceof MockPaymentAdapter)) {
          throw new AppError(403, 'MOCK_DISABLED', 'Mock payment endpoint is disabled in live payment mode');
        }
        const { gatewayOrderId } = MockPaySchema.parse(req.body);
        const gatewayPaymentId = `pay_mock_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const signature = paymentAdapter.signCheckout(gatewayOrderId, gatewayPaymentId);

        if (!paymentAdapter.verifyClientPayment({ gatewayOrderId, gatewayPaymentId, signature })) {
          throw new AppError(400, 'INVALID_SIGNATURE', 'Mock signature failed');
        }

        const result = await orderService.confirmPayment({
          gatewayOrderId,
          gatewayPaymentId,
        });

        res.json({
          order: result.order,
          alreadyConfirmed: result.alreadyConfirmed,
          gatewayPaymentId,
        });
      } catch (err) {
        next(err);
      }
    });
  }

  // Webhook uses raw Buffer body for exact HMAC SHA-256 verification
  router.post('/webhook', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res, next) => {
    try {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(JSON.stringify(req.body ?? {}));
      const signature = String(req.headers['x-razorpay-signature'] ?? '');

      if (!signature || !paymentAdapter.verifyWebhookSignature(rawBody, signature)) {
        throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Webhook signature verification failed');
      }

      const event = paymentAdapter.parseWebhookEvent(rawBody);
      if (event.status === 'CAPTURED') {
        const result = await orderService.confirmPayment({
          gatewayOrderId: event.gatewayOrderId,
          gatewayPaymentId: event.gatewayPaymentId,
          amountPaise: event.amountPaise,
          rawPayload: event.rawPayload,
        });
        res.json({
          status: 'ok',
          alreadyConfirmed: result.alreadyConfirmed,
          orderId: result.order.id,
          tokenNo: result.order.tokenNo,
        });
        return;
      }

      if (event.status === 'FAILED' && event.gatewayOrderId) {
        await orderService.markPaymentFailed(event.gatewayOrderId, event.rawPayload);
      }

      res.json({ status: 'ignored', event: event.event });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
