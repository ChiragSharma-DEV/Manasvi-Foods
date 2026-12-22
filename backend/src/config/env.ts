import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MONOREPO_ROOT = path.resolve(__dirname, '../../..');
// Load root .env if present, then local .env
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function resolveFromRoot(p: string): string {
  return path.isAbsolute(p) ? p : path.resolve(MONOREPO_ROOT, p);
}

export const DEFAULT_JWT_SECRET = 'dev-change-this-super-secret-jwt-key-32chars';
export const DEFAULT_QR_HMAC_SECRET = 'dev-change-this-qr-hmac-secret-key';
export const DEFAULT_STAFF_PASSWORD = 'canteen-staff-123';
export const DEFAULT_ADMIN_PASSWORD = 'canteen-admin-123';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  CORS_ORIGIN: z
    .string()
    .default('http://localhost:5173,http://localhost:5174,http://127.0.0.1:5173,http://127.0.0.1:5174'),
  CANTEEN_TIMEZONE: z.string().default('Asia/Kolkata'),
  CANTEEN_NAME: z.string().default('Manasvi Foods'),

  JWT_SECRET: z.string().min(8).default(DEFAULT_JWT_SECRET),
  TENANT_ENCRYPTION_KEY: z.string().default(''),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  LOGIN_MAX_FAILURES: z.coerce.number().int().min(3).max(20).default(5),
  LOGIN_LOCKOUT_MINUTES: z.coerce.number().int().min(1).max(120).default(15),
  QR_HMAC_SECRET: z.string().min(8).default(DEFAULT_QR_HMAC_SECRET),
  STAFF_DEFAULT_PASSWORD: z.string().min(6).default(DEFAULT_STAFF_PASSWORD),
  ADMIN_DEFAULT_PASSWORD: z.string().min(6).default(DEFAULT_ADMIN_PASSWORD),
  SUPER_ADMIN_DEFAULT_PASSWORD: z.string().min(6).default(DEFAULT_ADMIN_PASSWORD),
  PRINT_AGENT_DEFAULT_KEY: z.string().default('mf_pa_dev_key_1'),

  DB_CLIENT: z.enum(['auto', 'postgres', 'sqlite']).default('auto'),
  DATABASE_URL: z.string().default('postgresql://canteen:canteen_secret@localhost:5432/canteen_db'),
  SQLITE_PATH: z.string().default(path.join(MONOREPO_ROOT, 'data/canteen.db')).transform(resolveFromRoot),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),

  PAYMENT_PROVIDER: z.enum(['mock', 'razorpay']).default('mock'),
  OTP_PROVIDER: z.enum(['mock', 'webhook', 'twilio', 'msg91']).default('mock'),
  NOTIFICATION_PROVIDER: z.enum(['mock', 'webhook', 'twilio', 'msg91']).default('mock'),
  RAZORPAY_KEY_ID: z.string().default(''),
  RAZORPAY_KEY_SECRET: z.string().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().default(''),
});

export type AppEnv = z.infer<typeof EnvSchema>;

export function validateProductionConfig(parsed: AppEnv): void {
  if (parsed.NODE_ENV !== 'production') return;

  const errors: string[] = [];

  if (parsed.PAYMENT_PROVIDER === 'mock') {
    errors.push('PAYMENT_PROVIDER=mock is forbidden in production. Configure PAYMENT_PROVIDER=razorpay.');
  }

  if (parsed.OTP_PROVIDER === 'mock') {
    errors.push('OTP_PROVIDER=mock is forbidden in production. Configure a real OTP provider.');
  }

  if (parsed.NOTIFICATION_PROVIDER === 'mock') {
    errors.push('NOTIFICATION_PROVIDER=mock is forbidden in production. Configure a real notification provider.');
  }

  if (
    parsed.JWT_SECRET === DEFAULT_JWT_SECRET ||
    parsed.JWT_SECRET.startsWith('change-me') ||
    parsed.JWT_SECRET.length < 16
  ) {
    errors.push('JWT_SECRET must be changed from the default value (min 16 chars) in production.');
  }

  if (
    parsed.QR_HMAC_SECRET === DEFAULT_QR_HMAC_SECRET ||
    parsed.QR_HMAC_SECRET.startsWith('change-me') ||
    parsed.QR_HMAC_SECRET.length < 16
  ) {
    errors.push('QR_HMAC_SECRET must be changed from the default value (min 16 chars) in production.');
  }

  if (parsed.STAFF_DEFAULT_PASSWORD === DEFAULT_STAFF_PASSWORD) {
    errors.push('STAFF_DEFAULT_PASSWORD must be changed from the default value in production.');
  }

  if (parsed.ADMIN_DEFAULT_PASSWORD === DEFAULT_ADMIN_PASSWORD) {
    errors.push('ADMIN_DEFAULT_PASSWORD must be changed from the default value in production.');
  }

  if (parsed.SUPER_ADMIN_DEFAULT_PASSWORD === DEFAULT_ADMIN_PASSWORD) {
    errors.push('SUPER_ADMIN_DEFAULT_PASSWORD must be changed from the default value in production.');
  }

  if (parsed.PRINT_AGENT_DEFAULT_KEY === 'mf_pa_dev_key_1' || parsed.PRINT_AGENT_DEFAULT_KEY.length < 16) {
    errors.push('PRINT_AGENT_DEFAULT_KEY must be changed from the default value (min 16 chars) in production.');
  }

  if (!parsed.TENANT_ENCRYPTION_KEY || parsed.TENANT_ENCRYPTION_KEY.length < 16) {
    errors.push('TENANT_ENCRYPTION_KEY must be configured (min 16 chars) in production.');
  }

  if (
    parsed.PAYMENT_PROVIDER === 'razorpay' &&
    (!parsed.RAZORPAY_KEY_ID || !parsed.RAZORPAY_KEY_SECRET || !parsed.RAZORPAY_WEBHOOK_SECRET)
  ) {
    errors.push('RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET are required in production.');
  }

  const origins = parsed.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length === 0 || origins.includes('*')) {
    errors.push('CORS_ORIGIN must list explicit allowed origins (no wildcard *) in production.');
  }

  if (errors.length > 0) {
    throw new Error(`Unsafe production configuration:\n- ${errors.join('\n- ')}`);
  }
}

export function loadEnv(overrides?: Partial<Record<string, string>>): AppEnv {
  const merged = { ...process.env, ...overrides };
  const parsed = EnvSchema.parse(merged);
  validateProductionConfig(parsed);
  return parsed;
}

export const env = loadEnv();
