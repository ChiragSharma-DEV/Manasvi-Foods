import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { DbClient } from '../db/client.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { AppError } from '../middleware/error.js';
import { OtpAdapter } from '../notifications/otpAdapter.js';
import { sha256Hex, timingSafeHexEqual } from '../utils/crypto.js';
import { nowIso } from '../utils/time.js';

export interface StudentProfile {
  id: string;
  tenantId: string;
  phone: string;
  name: string;
}

export interface StudentTokenPayload {
  sub: string;
  tenantId: string;
  phone: string;
  name: string;
  role: 'STUDENT';
}

export function normalizePhone(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '').trim();
  if (digits.length < 10) return digits;
  return digits.slice(-10);
}

export function signStudentToken(payload: StudentTokenPayload): string {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: '30d' });
}

export function verifyStudentToken(token: string): StudentTokenPayload {
  const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
  if (
    typeof decoded === 'string' ||
    decoded.role !== 'STUDENT' ||
    !decoded.sub ||
    !decoded.phone ||
    !decoded.tenantId
  ) {
    throw new Error('Invalid student token');
  }
  return {
    sub: String(decoded.sub),
    tenantId: String(decoded.tenantId),
    phone: String(decoded.phone),
    name: String(decoded.name ?? 'Student'),
    role: 'STUDENT',
  };
}

export class StudentService {
  constructor(
    private readonly db: DbClient,
    private readonly otpAdapter: OtpAdapter
  ) {}

  async requestOtp(
    rawPhone: string,
    tenantId = DEFAULT_TENANT_ID,
    canteenName = env.CANTEEN_NAME
  ): Promise<{ devOtp?: string }> {
    const phone = normalizePhone(rawPhone);
    if (!/^\d{10}$/.test(phone)) {
      throw new AppError(400, 'INVALID_PHONE', 'Enter a valid 10-digit mobile number');
    }

    const code = String(crypto.randomInt(100000, 999999));
    await this.db.withTenantTransaction(tenantId, async (tx) => {
      const lockSuffix = tx.dialect === 'postgres' ? ' FOR UPDATE' : '';
      const recentRes = await tx.query<{ created_at: string }>(
        `SELECT created_at FROM student_otps
         WHERE tenant_id = $1 AND phone = $2 AND consumed_at IS NULL
         ORDER BY created_at DESC LIMIT 1${lockSuffix}`,
        [tenantId, phone]
      );
      if (recentRes.rowCount > 0) {
        const ageMs = Date.now() - new Date(recentRes.rows[0].created_at).getTime();
        if (ageMs >= 0 && ageMs < 30_000) {
          throw new AppError(429, 'OTP_COOLDOWN', 'Please wait 30 seconds before requesting another OTP.');
        }
      }

      if (tx.dialect === 'postgres') {
        await tx.execute(
          `INSERT INTO student_otps (id, tenant_id, phone, otp_hash, expires_at, attempts, created_at)
           VALUES ($1, $2, $3, $4, NOW() + INTERVAL '5 minutes', 0, NOW())`,
          [crypto.randomUUID(), tenantId, phone, sha256Hex(`${tenantId}:${phone}:${code}`)]
        );
      } else {
        const now = nowIso();
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
        await tx.execute(
          `INSERT INTO student_otps (id, tenant_id, phone, otp_hash, expires_at, attempts, created_at)
           VALUES ($1, $2, $3, $4, $5, 0, $6)`,
          [crypto.randomUUID(), tenantId, phone, sha256Hex(`${tenantId}:${phone}:${code}`), expiresAt, now]
        );
      }
    });

    await this.otpAdapter.sendOtp(phone, code, canteenName);

    return env.NODE_ENV === 'production' ? {} : { devOtp: code };
  }

  async verifyOtp(
    rawPhone: string,
    otp: string,
    name?: string,
    tenantId = DEFAULT_TENANT_ID
  ): Promise<{ student: StudentProfile; token: string }> {
    const phone = normalizePhone(rawPhone);
    const now = nowIso();
    const result = await this.db.withTenantTransaction(tenantId, async (tx) => {
      const expiredExpr = tx.dialect === 'postgres' ? '(expires_at <= NOW())' : '0';
      const lockSuffix = tx.dialect === 'postgres' ? ' FOR UPDATE' : '';
      const otpRes = await tx.query<{
        id: string;
        otp_hash: string;
        expires_at: string;
        attempts: number;
        consumed_at: string | null;
        is_expired: boolean | number;
      }>(
        `SELECT id, otp_hash, expires_at, attempts, consumed_at, ${expiredExpr} AS is_expired
         FROM student_otps
         WHERE tenant_id = $1 AND phone = $2
         ORDER BY created_at DESC
         LIMIT 1${lockSuffix}`,
        [tenantId, phone]
      );

      if (otpRes.rowCount === 0) {
        throw new AppError(400, 'OTP_NOT_FOUND', 'Please request an OTP first');
      }

      const record = otpRes.rows[0];
      if (record.consumed_at) {
        throw new AppError(400, 'OTP_USED', 'This OTP has already been used. Request a new one.');
      }
      const isExpired =
        tx.dialect === 'postgres'
          ? Boolean(record.is_expired)
          : new Date(record.expires_at).getTime() <= Date.now();
      if (isExpired) {
        throw new AppError(400, 'OTP_EXPIRED', 'OTP has expired. Please request a new one.');
      }
      if (Number(record.attempts) >= 5) {
        throw new AppError(429, 'OTP_MAX_ATTEMPTS', 'Too many wrong OTP attempts. Request a new OTP.');
      }

      const expectedHash = sha256Hex(`${tenantId}:${phone}:${otp.trim()}`);
      if (!timingSafeHexEqual(expectedHash, record.otp_hash)) {
        await tx.execute('UPDATE student_otps SET attempts = attempts + 1 WHERE id = $1', [record.id]);
        // Return sentinel so the attempts increment commits instead of rolling back
        return { invalidOtp: true as const };
      }

      const consumeRes = await tx.execute(
        'UPDATE student_otps SET consumed_at = $1 WHERE id = $2 AND consumed_at IS NULL',
        [now, record.id]
      );
      if (consumeRes.rowCount === 0) {
        throw new AppError(400, 'OTP_USED', 'This OTP has already been used. Request a new one.');
      }

      const existingStudent = await tx.query<{ id: string; phone: string; name: string }>(
        'SELECT id, phone, name FROM students WHERE tenant_id = $1 AND phone = $2',
        [tenantId, phone]
      );

      let student: StudentProfile;
      if (existingStudent.rowCount === 0) {
        const id = crypto.randomUUID();
        const finalName = name?.trim() || 'Student';
        await tx.execute(
          'INSERT INTO students (id, tenant_id, phone, name, last_login_at, created_at) VALUES ($1, $2, $3, $4, $5, $5)',
          [id, tenantId, phone, finalName, now]
        );
        student = { id, tenantId, phone, name: finalName };
      } else {
        const row = existingStudent.rows[0];
        const finalName = name?.trim() || row.name;
        await tx.execute('UPDATE students SET name = $1, last_login_at = $2 WHERE id = $3', [
          finalName,
          now,
          row.id,
        ]);
        student = { id: row.id, tenantId, phone: row.phone, name: finalName };
      }

      const token = signStudentToken({
        sub: student.id,
        tenantId,
        phone: student.phone,
        name: student.name,
        role: 'STUDENT',
      });

      return { invalidOtp: false as const, student, token };
    });

    if (result.invalidOtp) {
      throw new AppError(401, 'INVALID_OTP', 'Incorrect OTP');
    }

    return { student: result.student, token: result.token };
  }
}
