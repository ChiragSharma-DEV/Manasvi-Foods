import crypto from 'node:crypto';
import { DbClient } from '../db/client.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { nowIso } from '../utils/time.js';

export interface AuditLogEntry {
  id: string;
  tenantId: string;
  actorUserId: string | null;
  actorUsername: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  requestId: string | null;
  createdAt: string;
}

interface AuditLogRow {
  id: string;
  tenant_id: string;
  actor_user_id: string | null;
  actor_username: string;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details_json: string | null;
  ip_address: string | null;
  request_id: string | null;
  created_at: string;
}

export class AuditService {
  constructor(private readonly db: DbClient) {}

  async record(input: {
    tenantId?: string;
    actorUserId?: string | null;
    actorUsername: string;
    actorRole: string;
    action: string;
    entityType: string;
    entityId?: string | null;
    details?: Record<string, unknown>;
    ipAddress?: string | null;
    requestId?: string | null;
  }): Promise<void> {
    const id = crypto.randomUUID();
    const now = nowIso();
    const detailsJson = input.details ? JSON.stringify(input.details) : null;
    await this.db.execute(
      `INSERT INTO audit_logs (
         id, tenant_id, actor_user_id, actor_username, actor_role, action,
         entity_type, entity_id, details_json, ip_address, request_id, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        id,
        input.tenantId ?? DEFAULT_TENANT_ID,
        input.actorUserId ?? null,
        input.actorUsername,
        input.actorRole,
        input.action,
        input.entityType,
        input.entityId ?? null,
        detailsJson,
        input.ipAddress ?? null,
        input.requestId ?? null,
        now,
      ]
    );
  }

  async listLogs(
    tenantId = DEFAULT_TENANT_ID,
    filters?: {
      action?: string;
      actor?: string;
      limit?: number;
      offset?: number;
    }
  ): Promise<{ logs: AuditLogEntry[]; total: number }> {
    const limit = Math.min(200, Math.max(1, filters?.limit ?? 50));
    const offset = Math.max(0, filters?.offset ?? 0);
    const params: unknown[] = [tenantId];
    const conditions: string[] = ['tenant_id = $1'];

    if (filters?.action) {
      params.push(filters.action);
      conditions.push(`action = $${params.length}`);
    }
    if (filters?.actor) {
      params.push(`%${filters.actor.trim().toLowerCase()}%`);
      conditions.push(`LOWER(actor_username) LIKE $${params.length}`);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const countRes = await this.db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM audit_logs ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.cnt ?? 0);

    const listParams = [...params, limit, offset];
    const rowsRes = await this.db.query<AuditLogRow>(
      `SELECT * FROM audit_logs ${whereClause}
       ORDER BY created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      listParams
    );

    const logs: AuditLogEntry[] = rowsRes.rows.map((r) => {
      let parsed: Record<string, unknown> | null = null;
      if (r.details_json) {
        try {
          parsed = JSON.parse(r.details_json) as Record<string, unknown>;
        } catch {
          parsed = { raw: r.details_json };
        }
      }
      return {
        id: r.id,
        tenantId: r.tenant_id,
        actorUserId: r.actor_user_id,
        actorUsername: r.actor_username,
        actorRole: r.actor_role,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        details: parsed,
        ipAddress: r.ip_address,
        requestId: r.request_id,
        createdAt: String(r.created_at),
      };
    });

    return { logs, total };
  }
}
