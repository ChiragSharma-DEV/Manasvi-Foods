import { env } from '../config/env.js';
import { PaymentAdapter } from './adapter.js';
import { MockPaymentAdapter } from './mock.js';
import { RazorpayPaymentAdapter } from './razorpay.js';

export function createPaymentAdapter(
  provider = env.PAYMENT_PROVIDER,
  nodeEnv = env.NODE_ENV
): PaymentAdapter {
  if (nodeEnv === 'production' && provider === 'mock') {
    throw new Error('MockPaymentAdapter is disabled when NODE_ENV=production');
  }
  if (provider === 'razorpay') {
    return new RazorpayPaymentAdapter({
      keyId: env.RAZORPAY_KEY_ID,
      keySecret: env.RAZORPAY_KEY_SECRET,
      webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
    });
  }
  return new MockPaymentAdapter(env.QR_HMAC_SECRET);
}

export type { PaymentAdapter } from './adapter.js';
export { MockPaymentAdapter } from './mock.js';
export { RazorpayPaymentAdapter } from './razorpay.js';
