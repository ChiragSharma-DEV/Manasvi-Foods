import crypto from 'node:crypto';
import { timingSafeHexEqual } from '../utils/crypto.js';
import {
  ClientPaymentVerification,
  GatewayOrderRequest,
  GatewayOrderResponse,
  ParsedWebhookEvent,
  PaymentAdapter,
  RefundRequest,
  RefundResponse,
} from './adapter.js';

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}

export class RazorpayPaymentAdapter implements PaymentAdapter {
  readonly providerName = 'RAZORPAY' as const;
  private readonly config: RazorpayConfig;

  constructor(config: RazorpayConfig) {
    if (!config.keyId || !config.keySecret) {
      throw new Error('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are required for razorpay provider');
    }
    this.config = config;
  }

  async createOrder(req: GatewayOrderRequest): Promise<GatewayOrderResponse> {
    const authHeader = Buffer.from(`${this.config.keyId}:${this.config.keySecret}`).toString('base64');
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: req.amountPaise,
        currency: req.currency,
        receipt: req.receipt.slice(0, 40),
        notes: { internalOrderId: req.orderId },
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Razorpay createOrder failed (${response.status}): ${body}`);
    }

    const data = (await response.json()) as { id: string; amount: number; currency: string };
    return {
      provider: 'RAZORPAY',
      gatewayOrderId: data.id,
      amountPaise: data.amount,
      currency: data.currency,
      keyId: this.config.keyId,
    };
  }

  verifyClientPayment(input: ClientPaymentVerification): boolean {
    const expected = crypto
      .createHmac('sha256', this.config.keySecret)
      .update(`${input.gatewayOrderId}|${input.gatewayPaymentId}`)
      .digest('hex');
    return timingSafeHexEqual(expected, input.signature);
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    if (!this.config.webhookSecret) return false;
    const expected = crypto
      .createHmac('sha256', this.config.webhookSecret)
      .update(rawBody)
      .digest('hex');
    return timingSafeHexEqual(expected, signature);
  }

  parseWebhookEvent(rawBody: Buffer): ParsedWebhookEvent {
    const rawPayload = rawBody.toString('utf8');
    const parsed = JSON.parse(rawPayload) as {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            amount?: number;
          };
        };
      };
    };

    const event = parsed.event ?? 'unknown';
    const entity = parsed.payload?.payment?.entity;
    if (!entity?.id || !entity?.order_id) {
      return {
        event,
        gatewayOrderId: '',
        gatewayPaymentId: '',
        amountPaise: 0,
        status: 'IGNORED',
        rawPayload,
      };
    }

    if (event === 'payment.captured' || event === 'order.paid') {
      return {
        event,
        gatewayOrderId: entity.order_id,
        gatewayPaymentId: entity.id,
        amountPaise: Number(entity.amount ?? 0),
        status: 'CAPTURED',
        rawPayload,
      };
    }

    if (event === 'payment.failed') {
      return {
        event,
        gatewayOrderId: entity.order_id,
        gatewayPaymentId: entity.id,
        amountPaise: Number(entity.amount ?? 0),
        status: 'FAILED',
        rawPayload,
      };
    }

    return {
      event,
      gatewayOrderId: entity.order_id,
      gatewayPaymentId: entity.id,
      amountPaise: Number(entity.amount ?? 0),
      status: 'IGNORED',
      rawPayload,
    };
  }

  async refundPayment(req: RefundRequest): Promise<RefundResponse> {
    const authHeader = Buffer.from(`${this.config.keyId}:${this.config.keySecret}`).toString('base64');
    const response = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(req.gatewayPaymentId)}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: req.amountPaise,
          notes: req.reason ? { reason: req.reason } : undefined,
        }),
      }
    );

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Razorpay refund failed (${response.status}): ${body}`);
    }

    const data = (await response.json()) as { id: string };
    return {
      refundId: data.id,
      status: 'REFUNDED',
    };
  }
}
