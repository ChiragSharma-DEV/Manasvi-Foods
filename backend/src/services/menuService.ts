import crypto from 'node:crypto';
import { DbClient } from '../db/client.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { AppError } from '../middleware/error.js';
import { realtimeBus } from '../utils/events.js';
import { nowIso } from '../utils/time.js';

export interface MenuItemDto {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  category: string;
  pricePaise: number;
  isAvailable: boolean;
  isVeg: boolean;
  dailyStockLimit: number | null;
  remainingStock: number | null;
  lowStockThreshold: number;
  imageUrl: string;
  isLowStock: boolean;
  createdAt: string;
  updatedAt: string;
}

interface MenuItemRow {
  id: string;
  tenant_id: string;
  name: string;
  description: string;
  category: string;
  price_paise: number;
  is_available: boolean | number;
  is_veg: boolean | number;
  daily_stock_limit: number | null;
  remaining_stock: number | null;
  low_stock_threshold: number;
  image_url: string;
  created_at: string;
  updated_at: string;
}

function mapMenuRow(row: MenuItemRow): MenuItemDto {
  const remaining = row.remaining_stock !== null && row.remaining_stock !== undefined ? Number(row.remaining_stock) : null;
  const threshold = Number(row.low_stock_threshold ?? 5);
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    description: row.description,
    category: row.category,
    pricePaise: Number(row.price_paise),
    isAvailable: Boolean(row.is_available),
    isVeg: Boolean(row.is_veg ?? true),
    dailyStockLimit:
      row.daily_stock_limit !== null && row.daily_stock_limit !== undefined
        ? Number(row.daily_stock_limit)
        : null,
    remainingStock: remaining,
    lowStockThreshold: threshold,
    imageUrl: row.image_url ?? '',
    isLowStock: remaining !== null && remaining <= threshold,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class MenuService {
  constructor(private readonly db: DbClient) {}

  async listMenu(onlyAvailable = false, tenantId = DEFAULT_TENANT_ID): Promise<MenuItemDto[]> {
    const sql = onlyAvailable
      ? 'SELECT * FROM menu_items WHERE tenant_id = $1 AND is_available = $2 ORDER BY category ASC, name ASC'
      : 'SELECT * FROM menu_items WHERE tenant_id = $1 ORDER BY category ASC, name ASC';
    const res = onlyAvailable
      ? await this.db.query<MenuItemRow>(sql, [tenantId, true])
      : await this.db.query<MenuItemRow>(sql, [tenantId]);
    return res.rows.map(mapMenuRow);
  }

  async createItem(
    input: {
      name: string;
      description?: string;
      category: string;
      pricePaise: number;
      isAvailable?: boolean;
      isVeg?: boolean;
      dailyStockLimit?: number | null;
      remainingStock?: number | null;
      lowStockThreshold?: number;
      imageUrl?: string;
    },
    tenantId = DEFAULT_TENANT_ID
  ): Promise<MenuItemDto> {
    const id = crypto.randomUUID();
    const now = nowIso();
    const dailyLimit = input.dailyStockLimit ?? null;
    const remaining = input.remainingStock !== undefined ? input.remainingStock : dailyLimit;
    const available = remaining !== null && remaining <= 0 ? false : (input.isAvailable ?? true);

    await this.db.execute(
      `INSERT INTO menu_items (
         id, tenant_id, name, description, category, price_paise, is_available,
         is_veg, daily_stock_limit, remaining_stock, low_stock_threshold, image_url, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        id,
        tenantId,
        input.name.trim(),
        (input.description ?? '').trim(),
        input.category.trim(),
        input.pricePaise,
        available,
        input.isVeg ?? true,
        dailyLimit,
        remaining,
        input.lowStockThreshold ?? 5,
        (input.imageUrl ?? '').trim(),
        now,
        now,
      ]
    );
    const created = await this.getItemById(id, tenantId);
    realtimeBus.publish({ type: 'menu.updated', tenantId, timestamp: now });
    return created;
  }

  async updateItem(
    id: string,
    patch: {
      name?: string;
      description?: string;
      category?: string;
      pricePaise?: number;
      isAvailable?: boolean;
      isVeg?: boolean;
      dailyStockLimit?: number | null;
      remainingStock?: number | null;
      lowStockThreshold?: number;
      imageUrl?: string;
    },
    tenantId = DEFAULT_TENANT_ID
  ): Promise<MenuItemDto> {
    const now = nowIso();
    const updated = await this.db.withTenantTransaction(tenantId, async (tx) => {
      const lockSql =
        tx.dialect === 'postgres'
          ? 'SELECT * FROM menu_items WHERE id = $1 AND tenant_id = $2 FOR UPDATE'
          : 'SELECT * FROM menu_items WHERE id = $1 AND tenant_id = $2';
      const res = await tx.query<MenuItemRow>(lockSql, [id, tenantId]);
      if (res.rowCount === 0) {
        throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
      }
      const existing = mapMenuRow(res.rows[0]);
      const nextDailyLimit =
        patch.dailyStockLimit !== undefined ? patch.dailyStockLimit : existing.dailyStockLimit;
      let nextRemaining =
        patch.remainingStock !== undefined ? patch.remainingStock : existing.remainingStock;
      if (patch.dailyStockLimit !== undefined && patch.remainingStock === undefined) {
        nextRemaining = patch.dailyStockLimit;
      }
      const nextAvailable =
        nextRemaining !== null && nextRemaining <= 0
          ? false
          : patch.isAvailable !== undefined
            ? patch.isAvailable
            : existing.isAvailable;
      const manuallyUnavailableSql =
        patch.isAvailable !== undefined ? ', manually_unavailable = $14' : '';
      const params: unknown[] = [
        patch.name !== undefined ? patch.name.trim() : existing.name,
        patch.description !== undefined ? patch.description.trim() : existing.description,
        patch.category !== undefined ? patch.category.trim() : existing.category,
        patch.pricePaise !== undefined ? patch.pricePaise : existing.pricePaise,
        nextAvailable,
        patch.isVeg !== undefined ? patch.isVeg : existing.isVeg,
        nextDailyLimit,
        nextRemaining,
        patch.lowStockThreshold !== undefined ? patch.lowStockThreshold : existing.lowStockThreshold,
        patch.imageUrl !== undefined ? patch.imageUrl.trim() : existing.imageUrl,
        now,
        id,
        tenantId,
      ];
      if (patch.isAvailable !== undefined) {
        params.push(!patch.isAvailable);
      }

      await tx.execute(
        `UPDATE menu_items
         SET name = $1, description = $2, category = $3, price_paise = $4, is_available = $5,
             is_veg = $6, daily_stock_limit = $7, remaining_stock = $8, low_stock_threshold = $9,
             image_url = $10, updated_at = $11${manuallyUnavailableSql}
         WHERE id = $12 AND tenant_id = $13`,
        params
      );
      const afterRes = await tx.query<MenuItemRow>(
        'SELECT * FROM menu_items WHERE id = $1 AND tenant_id = $2',
        [id, tenantId]
      );
      return mapMenuRow(afterRes.rows[0]);
    });
    realtimeBus.publish({ type: 'menu.updated', tenantId, timestamp: now });
    return updated;
  }

  async resetDailyStocks(tenantId = DEFAULT_TENANT_ID): Promise<number> {
    const now = nowIso();
    const res = await this.db.execute(
      `UPDATE menu_items
       SET remaining_stock = daily_stock_limit, is_available = $1, manually_unavailable = $2, updated_at = $3
       WHERE tenant_id = $4 AND daily_stock_limit IS NOT NULL`,
      [true, false, now, tenantId]
    );
    realtimeBus.publish({ type: 'menu.updated', tenantId, timestamp: now });
    return res.rowCount;
  }

  async getItemById(id: string, tenantId = DEFAULT_TENANT_ID): Promise<MenuItemDto> {
    const res = await this.db.query<MenuItemRow>(
      'SELECT * FROM menu_items WHERE id = $1 AND tenant_id = $2',
      [id, tenantId]
    );
    if (res.rowCount === 0) {
      throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
    }
    return mapMenuRow(res.rows[0]);
  }
}
