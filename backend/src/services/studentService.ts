import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { DbClient } from '../db/client.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { AppError } from '../middleware/error.js';
import { OtpAdapter } from '../notifications/otpAdapter.js';
import { sha256Hex } from '../utils/crypto.js';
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
  const decoded = jwt.verify(token, env.JWT_SECRET);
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
    if (this.db.dialect === 'postgres') {
      await this.db.execute(
        `INSERT INTO student_otps (id, tenant_id, phone, otp_hash, expires_at, attempts, created_at)
         VALUES ($1, $2, $3, $4, NOW() + INTERVAL '5 minutes', 0, NOW())`,
        [crypto.randomUUID(), tenantId, phone, sha256Hex(`${tenantId}:${phone}:${code}`)]
      );
    } else {
      const now = nowIso();
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      await this.db.execute(
        `INSERT INTO student_otps (id, tenant_id, phone, otp_hash, expires_at, attempts, created_at)
         VALUES ($1, $2, $3, $4, $5, 0, $6)`,
        [crypto.randomUUID(), tenantId, phone, sha256Hex(`${tenantId}:${phone}:${code}`), expiresAt, now]
      );
    }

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
    const expiredExpr = this.db.dialect === 'postgres' ? '(expires_at <= NOW())' : '0';
    const otpRes = await this.db.query<{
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
       LIMIT 1`,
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
      this.db.dialect === 'postgres'
        ? Boolean(record.is_expired)
        : new Date(record.expires_at).getTime() <= Date.now();
    if (isExpired) {
      throw new AppError(400, 'OTP_EXPIRED', 'OTP has expired. Please request a new one.');
    }
    if (Number(record.attempts) >= 5) {
      throw new AppError(429, 'OTP_MAX_ATTEMPTS', 'Too many wrong OTP attempts. Request a new OTP.');
    }

    const expectedHash = sha256Hex(`${tenantId}:${phone}:${otp.trim()}`);
    if (expectedHash !== record.otp_hash) {
      await this.db.execute('UPDATE student_otps SET attempts = attempts + 1 WHERE id = $1', [record.id]);
      throw new AppError(401, 'INVALID_OTP', 'Incorrect OTP');
    }

    const now = nowIso();
    await this.db.execute('UPDATE student_otps SET consumed_at = $1 WHERE id = $2', [now, record.id]);

    const existingStudent = await this.db.query<{ id: string; phone: string; name: string }>(
      'SELECT id, phone, name FROM students WHERE tenant_id = $1 AND phone = $2',
      [tenantId, phone]
    );

    let student: StudentProfile;
    if (existingStudent.rowCount === 0) {
      const id = crypto.randomUUID();
      const finalName = name?.trim() || 'Student';
      await this.db.execute(
        'INSERT INTO students (id, tenant_id, phone, name, last_login_at, created_at) VALUES ($1, $2, $3, $4, $5, $5)',
        [id, tenantId, phone, finalName, now]
      );
      student = { id, tenantId, phone, name: finalName };
    } else {
      const row = existingStudent.rows[0];
      const finalName = name?.trim() || row.name;
      await this.db.execute('UPDATE students SET name = $1, last_login_at = $2 WHERE id = $3', [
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

    return { student, token };
  }
}
