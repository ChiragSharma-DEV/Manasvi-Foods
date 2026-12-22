import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export type UserRole = 'SUPER_ADMIN' | 'OWNER' | 'MANAGER' | 'STAFF';

export interface AuthPayload {
  sub: string;
  username: string;
  role: UserRole;
  tenantId: string;
}

const BCRYPT_ROUNDS = 10;

export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, BCRYPT_ROUNDS);
}

export function verifyPassword(password: string, stored: string): boolean {
  if (stored.startsWith('$2a$') || stored.startsWith('$2b$') || stored.startsWith('$2y$')) {
    return bcrypt.compareSync(password, stored);
  }
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function signAuthToken(
  payload: AuthPayload,
  secret = env.JWT_SECRET,
  expiresIn: string | number = env.JWT_ACCESS_EXPIRES_IN
): string {
  return jwt.sign(payload, secret, { expiresIn: expiresIn as jwt.SignOptions['expiresIn'] });
}

export function verifyAuthToken(token: string, secret = env.JWT_SECRET): AuthPayload {
  const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
  if (
    typeof decoded === 'string' ||
    !decoded.sub ||
    !decoded.username ||
    !decoded.role ||
    !decoded.tenantId
  ) {
    throw new Error('Invalid token payload');
  }
  return {
    sub: String(decoded.sub),
    username: String(decoded.username),
    role: decoded.role as UserRole,
    tenantId: String(decoded.tenantId),
  };
}

export function signOrderAccessToken(
  orderId: string,
  tenantId: string,
  secret = env.JWT_SECRET
): string {
  return jwt.sign({ sub: orderId, tenantId, typ: 'order_access' }, secret, {
    algorithm: 'HS256',
    expiresIn: '24h',
  });
}

export function verifyOrderAccessToken(
  token: string,
  expectedOrderId: string,
  expectedTenantId: string,
  secret = env.JWT_SECRET
): boolean {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
    return (
      typeof decoded !== 'string' &&
      decoded.typ === 'order_access' &&
      decoded.sub === expectedOrderId &&
      decoded.tenantId === expectedTenantId
    );
  } catch {
    return false;
  }
}

export function generateOpaqueToken(bytes = 48): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function getEncryptionKeyBytes(secret = env.TENANT_ENCRYPTION_KEY || env.JWT_SECRET): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptTenantSecret(plaintext: string, secret?: string): string {
  const key = getEncryptionKeyBytes(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptTenantSecret(ciphertext: string, secret?: string): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted tenant secret format');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getEncryptionKeyBytes(secret);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function generateQrCode(
  orderId: string,
  tokenDate: string,
  tokenNo: number,
  type: 'ORDER' | 'COLLECT',
  secret = env.QR_HMAC_SECRET
): string {
  const compactDate = tokenDate.replace(/-/g, '');
  const prefix = type === 'ORDER' ? 'O' : 'C';
  const mac = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}:${type}:${tokenDate}:${tokenNo}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  return `MF-${compactDate}-${String(tokenNo).padStart(3, '0')}-${prefix}-${mac}`;
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
