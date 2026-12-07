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

export class MockPaymentAdapter implements PaymentAdapter {
  readonly providerName = 'MOCK' as const;
  private readonly secret: string;

  constructor(secret = 'mock-payment-secret') {
    this.secret = secret;
  }

  async createOrder(req: GatewayOrderRequest): Promise<GatewayOrderResponse> {
    const gatewayOrderId = `order_mock_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    return {
      provider: 'MOCK',
      gatewayOrderId,
      amountPaise: req.amountPaise,
      currency: req.currency,
    };
  }

  signCheckout(gatewayOrderId: string, gatewayPaymentId: string): string {
    return crypto
      .createHmac('sha256', this.secret)
      .update(`${gatewayOrderId}|${gatewayPaymentId}`)
      .digest('hex');
  }

  signWebhook(rawBody: Buffer | string): string {
    return crypto.createHmac('sha256', this.secret).update(rawBody).digest('hex');
  }

  verifyClientPayment(input: ClientPaymentVerification): boolean {
    // Allow explicit mock signature helper OR standard HMAC signature
    const expected = this.signCheckout(input.gatewayOrderId, input.gatewayPaymentId);
    if (timingSafeHexEqual(expected, input.signature)) {
      return true;
    }
    return input.signature === `mock_sig_${input.gatewayOrderId}`;
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    const expected = this.signWebhook(rawBody);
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
            status?: string;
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
    if (!req.gatewayPaymentId) {
      throw new Error('Missing gatewayPaymentId for refund');
    }
    return {
      refundId: `rfnd_mock_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      status: 'REFUNDED',
    };
  }
}
