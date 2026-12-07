import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { DbClient } from '../db/client.js';
import { nowIso } from '../utils/time.js';

export interface OrderReadyNotificationInput {
  tenantId?: string;
  orderId: string;
  phone: string;
  studentName: string;
  tokenNo: number;
  canteenName: string;
  channel: 'SMS' | 'WHATSAPP';
}

export interface NotificationAdapter {
  readonly providerName: string;
  readonly isMock?: boolean;
  sendOrderReady(input: OrderReadyNotificationInput): Promise<{ delivered: boolean }>;
}

export class MockNotificationAdapter implements NotificationAdapter {
  readonly providerName = 'MOCK_SMS_WHATSAPP';
  readonly isMock = true;

  constructor(private readonly db: DbClient) {}

  async sendOrderReady(input: OrderReadyNotificationInput): Promise<{ delivered: boolean }> {
    const message = `${input.canteenName}: Hi ${input.studentName}, Token #${input.tokenNo} is READY for collection at the counter!`;
    await this.db.execute(
      `INSERT INTO notification_logs (id, tenant_id, order_id, channel, recipient, message, status, provider, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'SENT', $7, $8)`,
      [
        crypto.randomUUID(),
        input.tenantId ?? 'tenant_manasvi',
        input.orderId,
        input.channel,
        input.phone,
        message,
        this.providerName,
        nowIso(),
      ]
    );
    return { delivered: true };
  }
}

export class WebhookNotificationAdapter implements NotificationAdapter {
  readonly providerName: string;
  readonly isMock = false;

  constructor(
    private readonly db: DbClient,
    providerName: string,
    private readonly endpointUrl?: string
  ) {
    this.providerName = providerName.toUpperCase();
  }

  async sendOrderReady(input: OrderReadyNotificationInput): Promise<{ delivered: boolean }> {
    const message = `${input.canteenName}: Hi ${input.studentName}, Token #${input.tokenNo} is READY for collection at the counter!`;
    if (!this.endpointUrl) {
      throw new Error(`Notification provider ${this.providerName} requires SMS_WEBHOOK_URL in production`);
    }
    const res = await fetch(this.endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, message }),
    });
    const status = res.ok ? 'SENT' : 'FAILED';
    await this.db.execute(
      `INSERT INTO notification_logs (id, tenant_id, order_id, channel, recipient, message, status, provider, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        crypto.randomUUID(),
        input.tenantId ?? 'tenant_manasvi',
        input.orderId,
        input.channel,
        input.phone,
        message,
        status,
        this.providerName,
        nowIso(),
      ]
    );
    return { delivered: res.ok };
  }
}

export function createNotificationAdapter(
  db: DbClient,
  provider = env.NOTIFICATION_PROVIDER,
  nodeEnv = env.NODE_ENV
): NotificationAdapter {
  if (nodeEnv === 'production' && provider === 'mock') {
    throw new Error('MockNotificationAdapter is disabled when NODE_ENV=production');
  }
  if (provider === 'mock') {
    return new MockNotificationAdapter(db);
  }
  return new WebhookNotificationAdapter(db, provider, process.env.SMS_WEBHOOK_URL);
}
