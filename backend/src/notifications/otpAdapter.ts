import { env } from '../config/env.js';

export interface OtpAdapter {
  readonly providerName: string;
  readonly isMock?: boolean;
  sendOtp(phone: string, code: string, canteenName: string): Promise<void>;
}

export class MockOtpAdapter implements OtpAdapter {
  readonly providerName = 'MOCK_OTP';
  readonly isMock = true;
  public readonly sentOtps = new Map<string, string>();

  async sendOtp(phone: string, code: string, canteenName: string): Promise<void> {
    this.sentOtps.set(phone, code);
    if (process.env.NODE_ENV !== 'test') {
      console.log(`[MockOTP] (${canteenName}) OTP for ${phone}: ${code}`);
    }
  }
}

export class WebhookOtpAdapter implements OtpAdapter {
  readonly providerName: string;
  readonly isMock = false;

  constructor(providerName: string, private readonly endpointUrl?: string) {
    this.providerName = providerName.toUpperCase();
  }

  async sendOtp(phone: string, code: string, canteenName: string): Promise<void> {
    if (!this.endpointUrl) {
      throw new Error(`OTP provider ${this.providerName} requires SMS_WEBHOOK_URL in production`);
    }
    const res = await fetch(this.endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'OTP', phone, code, canteenName }),
    });
    if (!res.ok) {
      throw new Error(`OTP delivery failed (${res.status})`);
    }
  }
}

export function createOtpAdapter(
  provider = env.OTP_PROVIDER,
  nodeEnv = env.NODE_ENV
): OtpAdapter {
  if (nodeEnv === 'production' && provider === 'mock') {
    throw new Error('MockOtpAdapter is disabled when NODE_ENV=production');
  }
  if (provider === 'mock') {
    return new MockOtpAdapter();
  }
  return new WebhookOtpAdapter(provider, process.env.SMS_WEBHOOK_URL);
}
