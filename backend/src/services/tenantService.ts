import crypto from 'node:crypto';
import { DbClient } from '../db/client.js';
import { DEFAULT_TENANT_ID, DEFAULT_TENANT_SLUG } from '../db/migrations/001_saas_multitenant.js';
import { AppError } from '../middleware/error.js';
import {
  decryptTenantSecret,
  encryptTenantSecret,
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
} from '../utils/crypto.js';
import { nowIso } from '../utils/time.js';

export interface TenantDto {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  logoUrl: string;
  brandColor: string;
  gstNumber: string;
  gstRateBps: number;
  openingHours: { open: string; close: string };
  slotRules: { maxOrdersPerSlot: number };
  avgPrepMinutes: number;
  printerConfig: { paperWidth: 58 | 80 };
  hasPaymentKeys: boolean;
  paymentKeyIdMasked: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PrintAgentDto {
  id: string;
  tenantId: string;
  name: string;
  keyPrefix: string;
  paperWidth: number;
  lastHeartbeatAt: string | null;
  lastStatus: string;
  online: boolean;
  isActive: boolean;
}

interface TenantRow {
  id: string;
  slug: string;
  name: string;
  timezone?: string;
  logo_url: string;
  brand_color: string;
  gst_number: string;
  gst_rate_bps: number;
  opening_hours_json: string;
  slot_rules_json: string;
  avg_prep_minutes: number;
  printer_config_json: string;
  payment_config_encrypted: string | null;
  is_active: boolean | number;
  created_at: string;
  updated_at: string;
}

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapTenantRow(row: TenantRow): TenantDto {
  let hasPaymentKeys = false;
  let paymentKeyIdMasked: string | null = null;
  if (row.payment_config_encrypted) {
    try {
      const dec = JSON.parse(decryptTenantSecret(row.payment_config_encrypted)) as { keyId?: string };
      if (dec.keyId) {
        hasPaymentKeys = true;
        paymentKeyIdMasked = `${dec.keyId.slice(0, 8)}****`;
      }
    } catch {
      hasPaymentKeys = true;
    }
  }

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    timezone: row.timezone || 'Asia/Kolkata',
    logoUrl: row.logo_url ?? '',
    brandColor: row.brand_color ?? '#D97706',
    gstNumber: row.gst_number ?? '',
    gstRateBps: Number(row.gst_rate_bps ?? 0),
    openingHours: safeJson(row.opening_hours_json, { open: '08:00', close: '20:00' }),
    slotRules: safeJson(row.slot_rules_json, { maxOrdersPerSlot: 50 }),
    avgPrepMinutes: Number(row.avg_prep_minutes ?? 4),
    printerConfig: safeJson(row.printer_config_json, { paperWidth: 80 as 58 | 80 }),
    hasPaymentKeys,
    paymentKeyIdMasked,
    isActive: Boolean(row.is_active),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class TenantService {
  constructor(private readonly db: DbClient) {}

  async resolveTenantBySlugOrId(slugOrId?: string): Promise<TenantDto> {
    const key = (slugOrId || DEFAULT_TENANT_SLUG).trim().toLowerCase();
    const res = await this.db.query<TenantRow>(
      'SELECT * FROM tenants WHERE slug = $1 OR id = $1 LIMIT 1',
      [key]
    );
    if (res.rowCount === 0) {
      if (!slugOrId) {
        const defRes = await this.db.query<TenantRow>('SELECT * FROM tenants WHERE id = $1', [
          DEFAULT_TENANT_ID,
        ]);
        if (defRes.rowCount > 0) return mapTenantRow(defRes.rows[0]);
      }
      throw new AppError(404, 'TENANT_NOT_FOUND', `Canteen tenant "${slugOrId}" not found`);
    }
    const tenant = mapTenantRow(res.rows[0]);
    if (!tenant.isActive) {
      throw new AppError(403, 'TENANT_INACTIVE', 'This canteen account is currently suspended');
    }
    return tenant;
  }

  async getTenantById(tenantId: string): Promise<TenantDto> {
    const res = await this.db.query<TenantRow>('SELECT * FROM tenants WHERE id = $1', [tenantId]);
    if (res.rowCount === 0) {
      throw new AppError(404, 'TENANT_NOT_FOUND', 'Tenant not found');
    }
    return mapTenantRow(res.rows[0]);
  }

  async listTenants(): Promise<TenantDto[]> {
    const res = await this.db.query<TenantRow>('SELECT * FROM tenants ORDER BY created_at ASC');
    return res.rows.map(mapTenantRow);
  }

  async createTenant(input: {
    slug: string;
    name: string;
    brandColor?: string;
    gstNumber?: string;
    gstRateBps?: number;
    ownerUsername: string;
    ownerPassword: string;
  }): Promise<{ tenant: TenantDto; printAgentKey: string }> {
    const slug = input.slug.trim().toLowerCase();
    const existing = await this.db.query('SELECT id FROM tenants WHERE slug = $1', [slug]);
    if (existing.rowCount > 0) {
      throw new AppError(409, 'TENANT_SLUG_TAKEN', `Slug "${slug}" is already in use`);
    }

    const tenantId = `tenant_${crypto.randomUUID().slice(0, 12)}`;
    const now = nowIso();
    const rawAgentKey = `mf_pa_${generateOpaqueToken(18)}`;

    await this.db.withTransaction(async (tx) => {
      await tx.execute(
        `INSERT INTO tenants (
           id, slug, name, brand_color, gst_number, gst_rate_bps, avg_prep_minutes, is_active, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, 4, $7, $8, $8)`,
        [
          tenantId,
          slug,
          input.name.trim(),
          input.brandColor ?? '#D97706',
          input.gstNumber ?? '',
          input.gstRateBps ?? 0,
          true,
          now,
        ]
      );

      await tx.execute(
        `INSERT INTO users (id, tenant_id, username, password_hash, role, created_at)
         VALUES ($1, $2, $3, $4, 'OWNER', $5)`,
        [crypto.randomUUID(), tenantId, input.ownerUsername.trim(), hashPassword(input.ownerPassword), now]
      );

      await tx.execute(
        `INSERT INTO print_agents (id, tenant_id, name, api_key_hash, key_prefix, paper_width, last_status, is_active, created_at)
         VALUES ($1, $2, $3, $4, $5, 80, 'OFFLINE', $6, $7)`,
        [
          crypto.randomUUID(),
          tenantId,
          `${input.name.trim()} Printer #1`,
          sha256Hex(rawAgentKey),
          rawAgentKey.slice(0, 12),
          true,
          now,
        ]
      );
    });

    const tenant = await this.getTenantById(tenantId);
    return { tenant, printAgentKey: rawAgentKey };
  }

  async updateTenantSettings(
    tenantId: string,
    patch: {
      name?: string;
      timezone?: string;
      logoUrl?: string;
      brandColor?: string;
      gstNumber?: string;
      gstRateBps?: number;
      openingHours?: { open: string; close: string };
      slotRules?: { maxOrdersPerSlot: number };
      avgPrepMinutes?: number;
      printerConfig?: { paperWidth: 58 | 80 };
      paymentKeys?: { keyId: string; keySecret: string; webhookSecret: string } | null;
    }
  ): Promise<TenantDto> {
    const res = await this.db.query<TenantRow>('SELECT * FROM tenants WHERE id = $1', [tenantId]);
    if (res.rowCount === 0) throw new AppError(404, 'TENANT_NOT_FOUND', 'Tenant not found');
    const existing = res.rows[0];

    let encryptedPay = existing.payment_config_encrypted;
    if (patch.paymentKeys === null) {
      encryptedPay = null;
    } else if (patch.paymentKeys) {
      encryptedPay = encryptTenantSecret(JSON.stringify(patch.paymentKeys));
    }

    const now = nowIso();
    await this.db.execute(
      `UPDATE tenants
       SET name = $1, timezone = $2, logo_url = $3, brand_color = $4, gst_number = $5, gst_rate_bps = $6,
           opening_hours_json = $7, slot_rules_json = $8, avg_prep_minutes = $9,
           printer_config_json = $10, payment_config_encrypted = $11, updated_at = $12
       WHERE id = $13`,
      [
        patch.name !== undefined ? patch.name.trim() : existing.name,
        patch.timezone !== undefined ? patch.timezone.trim() : existing.timezone || 'Asia/Kolkata',
        patch.logoUrl !== undefined ? patch.logoUrl.trim() : existing.logo_url,
        patch.brandColor !== undefined ? patch.brandColor : existing.brand_color,
        patch.gstNumber !== undefined ? patch.gstNumber.trim().toUpperCase() : existing.gst_number,
        patch.gstRateBps !== undefined ? patch.gstRateBps : existing.gst_rate_bps,
        patch.openingHours !== undefined ? JSON.stringify(patch.openingHours) : existing.opening_hours_json,
        patch.slotRules !== undefined ? JSON.stringify(patch.slotRules) : existing.slot_rules_json,
        patch.avgPrepMinutes !== undefined ? patch.avgPrepMinutes : existing.avg_prep_minutes,
        patch.printerConfig !== undefined ? JSON.stringify(patch.printerConfig) : existing.printer_config_json,
        encryptedPay,
        now,
        tenantId,
      ]
    );

    return this.getTenantById(tenantId);
  }

  async listPrintAgents(tenantId: string): Promise<PrintAgentDto[]> {
    const onlineExpr =
      this.db.dialect === 'postgres'
        ? "(last_heartbeat_at IS NOT NULL AND last_heartbeat_at >= NOW() - INTERVAL '20 seconds')"
        : "(last_heartbeat_at IS NOT NULL AND last_heartbeat_at >= datetime('now', '-20 seconds'))";

    const res = await this.db.query<{
      id: string;
      tenant_id: string;
      name: string;
      key_prefix: string;
      paper_width: number;
      last_heartbeat_at: string | null;
      last_status: string;
      is_active: boolean | number;
      is_online: boolean | number;
    }>(
      `SELECT id, tenant_id, name, key_prefix, paper_width, last_heartbeat_at, last_status, is_active,
              ${onlineExpr} AS is_online
       FROM print_agents WHERE tenant_id = $1 ORDER BY created_at ASC`,
      [tenantId]
    );

    return res.rows.map((r) => {
      const online = Boolean(r.is_active) && Boolean(r.is_online);
      return {
        id: r.id,
        tenantId: r.tenant_id,
        name: r.name,
        keyPrefix: r.key_prefix,
        paperWidth: Number(r.paper_width),
        lastHeartbeatAt: r.last_heartbeat_at ? String(r.last_heartbeat_at) : null,
        lastStatus: online ? 'ONLINE' : 'OFFLINE',
        online,
        isActive: Boolean(r.is_active),
      };
    });
  }

  async createPrintAgent(tenantId: string, name: string, paperWidth: 58 | 80 = 80): Promise<{
    agent: PrintAgentDto;
    apiKey: string;
  }> {
    const id = crypto.randomUUID();
    const apiKey = `mf_pa_${generateOpaqueToken(18)}`;
    const now = nowIso();
    await this.db.execute(
      `INSERT INTO print_agents (id, tenant_id, name, api_key_hash, key_prefix, paper_width, last_status, is_active, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'OFFLINE', $7, $8)`,
      [id, tenantId, name.trim(), sha256Hex(apiKey), apiKey.slice(0, 12), paperWidth, true, now]
    );
    const list = await this.listPrintAgents(tenantId);
    const agent = list.find((a) => a.id === id)!;
    return { agent, apiKey };
  }

  async authenticatePrintAgent(rawKey: string): Promise<{ agentId: string; tenantId: string; name: string }> {
    const hash = sha256Hex(rawKey.trim());
    return this.db.withTransaction(async (tx) => {
      const res = await tx.query<{
        id: string;
        tenant_id: string;
        name: string;
        is_active: boolean | number;
      }>('SELECT id, tenant_id, name, is_active FROM print_agents WHERE api_key_hash = $1', [hash]);

      if (res.rowCount === 0 || !res.rows[0].is_active) {
        throw new AppError(401, 'INVALID_PRINT_AGENT_KEY', 'Invalid or inactive print agent API key');
      }
      return {
        agentId: res.rows[0].id,
        tenantId: res.rows[0].tenant_id,
        name: res.rows[0].name,
      };
    });
  }

  async recordPrintAgentHeartbeat(agentId: string, tenantId: string, status = 'ONLINE'): Promise<void> {
    await this.db.withTenantTransaction(tenantId, async (tx) => {
      if (tx.dialect === 'postgres') {
        await tx.execute(
          'UPDATE print_agents SET last_heartbeat_at = NOW(), last_status = $1 WHERE id = $2 AND tenant_id = $3',
          [status, agentId, tenantId]
        );
        return;
      }
      await tx.execute(
        "UPDATE print_agents SET last_heartbeat_at = datetime('now'), last_status = $1 WHERE id = $2 AND tenant_id = $3",
        [status, agentId, tenantId]
      );
    });
  }
}
