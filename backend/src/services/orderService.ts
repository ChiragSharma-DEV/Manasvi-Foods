import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { DbClient, DbExecutor } from '../db/client.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { ensureTodayPickupSlots } from '../db/seed.js';
import { AppError } from '../middleware/error.js';
import { NotificationAdapter } from '../notifications/notificationAdapter.js';
import { PaymentAdapter } from '../payments/adapter.js';
import { generateQrCode } from '../utils/crypto.js';
import { realtimeBus } from '../utils/events.js';
import { AuditService } from './auditService.js';
import { getCanteenDateString, nowIso } from '../utils/time.js';

function sanitizeThermalText(text: string | undefined | null, fallback = ''): string {
  const cleaned = String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\u0020-\u007e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'PREPARING'
  | 'READY'
  | 'COLLECTED'
  | 'CANCELLED';

export type RefundStatus = 'NONE' | 'PENDING' | 'REFUNDED' | 'FAILED';

export interface OrderItemDto {
  id: string;
  menuItemId: string;
  itemName: string;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
}

export interface CouponDto {
  id: string;
  orderId: string;
  type: 'ORDER' | 'COLLECT';
  tokenDate: string;
  tokenNo: number;
  qrCode: string;
  printedAt: string | null;
  invalidatedAt: string | null;
  createdAt: string;
}

export interface PrintJobDto {
  id: string;
  tenantId: string;
  orderId: string;
  couponId: string;
  couponType: 'ORDER' | 'COLLECT';
  status: 'PENDING' | 'PRINTING' | 'DONE' | 'FAILED';
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string;
  lastError: string | null;
  printedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PickupSlotDto {
  id: string;
  slotDate: string;
  label: string;
  startTime: string;
  endTime: string;
  maxOrders: number;
  bookedCount: number;
  remainingCapacity: number;
  isActive: boolean;
}

export interface OrderDto {
  id: string;
  tenantId: string;
  studentId: string | null;
  studentName: string;
  studentPhone: string | null;
  status: OrderStatus;
  subtotalPaise: number;
  taxPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  gstRateBps: number;
  totalPaise: number;
  tokenDate: string | null;
  tokenNo: number | null;
  pickupSlotId: string | null;
  pickupSlotLabel: string | null;
  estimatedReadyAt: string | null;
  readyAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  refundStatus: RefundStatus;
  refundAmountPaise: number;
  gatewayRefundId: string | null;
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
  collectedAt: string | null;
  items: OrderItemDto[];
  coupons: CouponDto[];
  printJobs?: PrintJobDto[];
  payment?: {
    provider: string;
    gatewayOrderId: string;
    gatewayPaymentId: string | null;
    status: string;
    keyId?: string;
  };
}

interface OrderRow {
  id: string;
  tenant_id: string;
  student_id: string | null;
  student_name: string;
  student_phone: string | null;
  status: OrderStatus;
  subtotal_paise: number;
  tax_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  gst_rate_bps: number;
  total_paise: number;
  token_date: string | null;
  token_no: number | null;
  pickup_slot_id: string | null;
  pickup_slot_label: string | null;
  estimated_ready_at: string | null;
  ready_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  refund_status: RefundStatus;
  refund_amount_paise: number;
  gateway_refund_id: string | null;
  created_at: string;
  updated_at: string;
  paid_at: string | null;
  collected_at: string | null;
}

interface OrderItemRow {
  id: string;
  order_id: string;
  menu_item_id: string;
  item_name: string;
  unit_price_paise: number;
  quantity: number;
  line_total_paise: number;
}

interface CouponRow {
  id: string;
  order_id: string;
  type: 'ORDER' | 'COLLECT';
  token_date: string;
  token_no: number;
  qr_code: string;
  printed_at: string | null;
  invalidated_at: string | null;
  created_at: string;
}

interface PrintJobRow {
  id: string;
  tenant_id: string;
  order_id: string;
  coupon_id: string;
  coupon_type: 'ORDER' | 'COLLECT';
  status: 'PENDING' | 'PRINTING' | 'DONE' | 'FAILED';
  attempts: number;
  max_attempts: number;
  next_retry_at: string;
  last_error: string | null;
  printed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface PaymentRow {
  id: string;
  order_id: string;
  provider: string;
  gateway_order_id: string;
  gateway_payment_id: string | null;
  amount_paise: number;
  status: string;
}

interface PickupSlotRow {
  id: string;
  slot_date: string;
  label: string;
  start_time: string;
  end_time: string;
  max_orders: number;
  booked_count: number;
  is_active: boolean | number;
}

function mapOrderItem(r: OrderItemRow): OrderItemDto {
  return {
    id: r.id,
    menuItemId: r.menu_item_id,
    itemName: r.item_name,
    unitPricePaise: Number(r.unit_price_paise),
    quantity: Number(r.quantity),
    lineTotalPaise: Number(r.line_total_paise),
  };
}

function mapCoupon(r: CouponRow): CouponDto {
  return {
    id: r.id,
    orderId: r.order_id,
    type: r.type,
    tokenDate: r.token_date,
    tokenNo: Number(r.token_no),
    qrCode: r.qr_code,
    printedAt: r.printed_at ? String(r.printed_at) : null,
    invalidatedAt: r.invalidated_at ? String(r.invalidated_at) : null,
    createdAt: String(r.created_at),
  };
}

function mapPrintJob(r: PrintJobRow): PrintJobDto {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    orderId: r.order_id,
    couponId: r.coupon_id,
    couponType: r.coupon_type,
    status: r.status,
    attempts: Number(r.attempts),
    maxAttempts: Number(r.max_attempts),
    nextRetryAt: String(r.next_retry_at),
    lastError: r.last_error,
    printedAt: r.printed_at ? String(r.printed_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapSlot(r: PickupSlotRow): PickupSlotDto {
  const max = Number(r.max_orders);
  const booked = Number(r.booked_count);
  return {
    id: r.id,
    slotDate: r.slot_date,
    label: r.label,
    startTime: r.start_time,
    endTime: r.end_time,
    maxOrders: max,
    bookedCount: booked,
    remainingCapacity: Math.max(0, max - booked),
    isActive: Boolean(r.is_active),
  };
}

export function buildPrintPayloadJson(params: {
  canteenName?: string;
  gstNumber?: string;
  orderId: string;
  couponType: 'ORDER' | 'COLLECT';
  tokenDate: string;
  tokenNo: number;
  qrCode: string;
  studentName: string;
  pickupSlotLabel?: string | null;
  items: OrderItemDto[];
  subtotalPaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  taxPaise?: number;
  gstRateBps?: number;
  totalPaise: number;
  paidAt: string;
}): string {
  return JSON.stringify({
    canteenName: sanitizeThermalText(params.canteenName ?? env.CANTEEN_NAME, 'MANASVI FOODS'),
    gstNumber: params.gstNumber ? sanitizeThermalText(params.gstNumber) : '',
    couponType: params.couponType,
    copyLabel: params.couponType === 'ORDER' ? 'KITCHEN COPY' : 'STUDENT COPY',
    orderId: params.orderId,
    tokenDate: sanitizeThermalText(params.tokenDate, '1970-01-01'),
    tokenNo: params.tokenNo,
    qrCode: sanitizeThermalText(params.qrCode, params.orderId),
    studentName: sanitizeThermalText(params.studentName, 'Guest'),
    pickupSlotLabel: params.pickupSlotLabel ? sanitizeThermalText(params.pickupSlotLabel) : null,
    items: params.items.map((i, idx) => ({
      name: sanitizeThermalText(i.itemName, `Menu Item ${idx + 1}`),
      quantity: i.quantity,
      unitPricePaise: i.unitPricePaise,
      lineTotalPaise: i.lineTotalPaise,
    })),
    subtotalPaise: params.subtotalPaise ?? params.totalPaise,
    cgstPaise: params.cgstPaise ?? 0,
    sgstPaise: params.sgstPaise ?? 0,
    taxPaise: params.taxPaise ?? 0,
    gstRateBps: params.gstRateBps ?? 0,
    totalPaise: params.totalPaise,
    orderTime: params.paidAt,
  });
}

async function allocateNextDailyToken(
  tx: DbExecutor,
  tenantId: string,
  tokenDate: string
): Promise<number> {
  await tx.execute(
    `INSERT INTO daily_token_counters (tenant_id, token_date, last_token_no)
     VALUES ($1, $2, 0)
     ON CONFLICT (tenant_id, token_date) DO NOTHING`,
    [tenantId, tokenDate]
  );

  if (tx.dialect === 'postgres') {
    const locked = await tx.query<{ last_token_no: number }>(
      'SELECT last_token_no FROM daily_token_counters WHERE tenant_id = $1 AND token_date = $2 FOR UPDATE',
      [tenantId, tokenDate]
    );
    const nextToken = Number(locked.rows[0].last_token_no) + 1;
    const updated = await tx.query<{ last_token_no: number }>(
      'UPDATE daily_token_counters SET last_token_no = $1 WHERE tenant_id = $2 AND token_date = $3 RETURNING last_token_no',
      [nextToken, tenantId, tokenDate]
    );
    return Number(updated.rows[0].last_token_no);
  }

  const updated = await tx.query<{ last_token_no: number }>(
    'UPDATE daily_token_counters SET last_token_no = last_token_no + 1 WHERE tenant_id = $1 AND token_date = $2 RETURNING last_token_no',
    [tenantId, tokenDate]
  );
  return Number(updated.rows[0].last_token_no);
}

export class OrderService {
  constructor(
    private readonly db: DbClient,
    private readonly paymentAdapter: PaymentAdapter,
    private readonly notificationAdapter?: NotificationAdapter,
    private readonly auditService?: AuditService,
    private readonly nowFn: () => Date = () => new Date()
  ) {}

  private currentIso(): string {
    return this.nowFn().toISOString();
  }

  private async getTenantConfig(
    txOrDb: DbExecutor,
    tenantId: string
  ): Promise<{ name: string; timezone: string; gstNumber: string; gstRateBps: number; avgPrepMinutes: number }> {
    const res = await txOrDb.query<{
      name: string;
      timezone: string | null;
      gst_number: string;
      gst_rate_bps: number;
      avg_prep_minutes: number;
    }>('SELECT name, timezone, gst_number, gst_rate_bps, avg_prep_minutes FROM tenants WHERE id = $1', [tenantId]);
    const row = res.rows[0];
    return {
      name: row?.name ?? env.CANTEEN_NAME,
      timezone: row?.timezone || env.CANTEEN_TIMEZONE || 'Asia/Kolkata',
      gstNumber: row?.gst_number ?? '',
      gstRateBps: Number(row?.gst_rate_bps ?? 0),
      avgPrepMinutes: Number(row?.avg_prep_minutes ?? 4),
    };
  }

  private async computeEstimatedReadyAtInTx(
    tx: DbExecutor,
    tenantId: string,
    tokenDate: string,
    avgMinutes: number
  ): Promise<string> {
    const activeRes = await tx.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM orders
       WHERE tenant_id = $1 AND token_date = $2 AND status IN ('PAID', 'PREPARING')`,
      [tenantId, tokenDate]
    );
    const activeOrders = Number(activeRes.rows[0]?.cnt ?? 0);
    const waitMinutes = Math.min(60, Math.max(avgMinutes, Math.ceil((activeOrders + 1) * (avgMinutes * 0.65))));
    return new Date(this.nowFn().getTime() + waitMinutes * 60 * 1000).toISOString();
  }

  async getQueueEstimate(
    tenantId = DEFAULT_TENANT_ID
  ): Promise<{ activeOrders: number; avgPrepMinutes: number; estimatedWaitMinutes: number }> {
    const tenantCfg = await this.getTenantConfig(this.db, tenantId);
    const today = getCanteenDateString(this.nowFn(), tenantCfg.timezone);
    const activeRes = await this.db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM orders
       WHERE tenant_id = $1 AND token_date = $2 AND status IN ('PAID', 'PREPARING')`,
      [tenantId, today]
    );
    const activeOrders = Number(activeRes.rows[0]?.cnt ?? 0);
    const avgPrepMinutes = tenantCfg.avgPrepMinutes;
    const estimatedWaitMinutes = Math.min(
      60,
      Math.max(avgPrepMinutes, Math.ceil((activeOrders + 1) * (avgPrepMinutes * 0.65)))
    );
    return { activeOrders, avgPrepMinutes, estimatedWaitMinutes };
  }

  async listPickupSlots(date?: string, tenantId = DEFAULT_TENANT_ID): Promise<PickupSlotDto[]> {
    const targetDate = date ?? getCanteenDateString(this.nowFn(), (await this.getTenantConfig(this.db, tenantId)).timezone);
    await ensureTodayPickupSlots(this.db, targetDate, tenantId);
    const res = await this.db.query<PickupSlotRow>(
      `SELECT * FROM pickup_slots WHERE tenant_id = $1 AND slot_date = $2 AND is_active = $3 ORDER BY start_time ASC`,
      [tenantId, targetDate, true]
    );
    return res.rows.map(mapSlot);
  }

  async createPickupSlot(
    input: {
      slotDate?: string;
      label: string;
      startTime: string;
      endTime: string;
      maxOrders: number;
    },
    tenantId = DEFAULT_TENANT_ID
  ): Promise<PickupSlotDto> {
    const slotDate =
      input.slotDate ?? getCanteenDateString(this.nowFn(), (await this.getTenantConfig(this.db, tenantId)).timezone);
    const id = crypto.randomUUID();
    const now = nowIso();
    await this.db.execute(
      `INSERT INTO pickup_slots (id, tenant_id, slot_date, label, start_time, end_time, max_orders, booked_count, is_active, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9)`,
      [id, tenantId, slotDate, input.label.trim(), input.startTime, input.endTime, input.maxOrders, true, now]
    );
    const res = await this.db.query<PickupSlotRow>(
      'SELECT * FROM pickup_slots WHERE id = $1 AND tenant_id = $2',
      [id, tenantId]
    );
    return mapSlot(res.rows[0]);
  }

  private async releaseOrderInventoryInTx(
    tx: DbExecutor,
    tenantId: string,
    orderId: string,
    now: string
  ): Promise<void> {
    const orderRes = await tx.query<{ pickup_slot_id: string | null; stock_reserved?: boolean | number }>(
      'SELECT pickup_slot_id, stock_reserved FROM orders WHERE id = $1 AND tenant_id = $2',
      [orderId, tenantId]
    );
    const orderRow = orderRes.rows[0];
    if (!orderRow || orderRow.stock_reserved === false || orderRow.stock_reserved === 0) {
      return;
    }

    const itemsRes = await tx.query<{ menu_item_id: string; quantity: number }>(
      'SELECT menu_item_id, quantity FROM order_items WHERE order_id = $1 AND tenant_id = $2',
      [orderId, tenantId]
    );
    for (const item of itemsRes.rows) {
      await tx.execute(
        `UPDATE menu_items
         SET remaining_stock = CASE WHEN remaining_stock IS NOT NULL THEN remaining_stock + $1 ELSE NULL END,
             is_available = CASE
               WHEN manually_unavailable = $2 THEN is_available
               WHEN remaining_stock IS NOT NULL AND remaining_stock + $1 > 0 THEN $2
               ELSE is_available
             END,
             updated_at = $3
         WHERE id = $4 AND tenant_id = $5`,
        [Number(item.quantity), true, now, item.menu_item_id, tenantId]
      );
    }

    const slotId = orderRow.pickup_slot_id;
    if (slotId) {
      const clampExpr = tx.dialect === 'postgres' ? 'GREATEST(0, booked_count - 1)' : 'MAX(0, booked_count - 1)';
      await tx.execute(
        `UPDATE pickup_slots SET booked_count = ${clampExpr} WHERE id = $1 AND tenant_id = $2`,
        [slotId, tenantId]
      );
    }

    await tx.execute('UPDATE orders SET stock_reserved = $1 WHERE id = $2 AND tenant_id = $3', [
      false,
      orderId,
      tenantId,
    ]);
  }

  private async finalizePaidOrderInTx(
    tx: DbExecutor,
    params: {
      tenantId: string;
      orderId: string;
      studentName: string;
      pickupSlotLabel: string | null;
      subtotalPaise: number;
      cgstPaise: number;
      sgstPaise: number;
      taxPaise: number;
      gstRateBps: number;
      totalPaise: number;
      now: string;
      tokenDateOverride?: string;
    }
  ): Promise<number> {
    const tenantCfg = await this.getTenantConfig(tx, params.tenantId);
    const tokenDate = params.tokenDateOverride ?? getCanteenDateString(this.nowFn(), tenantCfg.timezone);
    const tokenNo = await allocateNextDailyToken(tx, params.tenantId, tokenDate);
    const estimatedReadyAt = await this.computeEstimatedReadyAtInTx(
      tx,
      params.tenantId,
      tokenDate,
      tenantCfg.avgPrepMinutes
    );

    await tx.execute(
      `UPDATE orders
       SET status = 'PAID', token_date = $1, token_no = $2, paid_at = $3, estimated_ready_at = $4, updated_at = $3
       WHERE id = $5 AND tenant_id = $6`,
      [tokenDate, tokenNo, params.now, estimatedReadyAt, params.orderId, params.tenantId]
    );

    const itemsRes = await tx.query<OrderItemRow>(
      'SELECT * FROM order_items WHERE order_id = $1 AND tenant_id = $2 ORDER BY id ASC',
      [params.orderId, params.tenantId]
    );
    const items = itemsRes.rows.map(mapOrderItem);

    for (const couponType of ['ORDER', 'COLLECT'] as const) {
      const couponId = crypto.randomUUID();
      const qrCode = generateQrCode(params.orderId, tokenDate, tokenNo, couponType);

      await tx.execute(
        `INSERT INTO coupons (id, tenant_id, order_id, type, token_date, token_no, qr_code, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [couponId, params.tenantId, params.orderId, couponType, tokenDate, tokenNo, qrCode, params.now]
      );

      const payloadJson = buildPrintPayloadJson({
        canteenName: tenantCfg.name,
        gstNumber: tenantCfg.gstNumber,
        orderId: params.orderId,
        couponType,
        tokenDate,
        tokenNo,
        qrCode,
        studentName: params.studentName,
        pickupSlotLabel: params.pickupSlotLabel,
        items,
        subtotalPaise: params.subtotalPaise,
        cgstPaise: params.cgstPaise,
        sgstPaise: params.sgstPaise,
        taxPaise: params.taxPaise,
        gstRateBps: params.gstRateBps,
        totalPaise: params.totalPaise,
        paidAt: params.now,
      });

      const nextRetryExpr = tx.dialect === 'postgres' ? 'NOW()' : '$8';
      await tx.execute(
        `INSERT INTO print_jobs (
           id, tenant_id, order_id, coupon_id, coupon_type, idempotency_key, payload_json,
           status, attempts, max_attempts, next_retry_at, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', 0, 5, ${nextRetryExpr}, $8, $8)`,
        [
          crypto.randomUUID(),
          params.tenantId,
          params.orderId,
          couponId,
          couponType,
          `initial:${couponId}`,
          payloadJson,
          params.now,
        ]
      );
    }

    return tokenNo;
  }

  private async insertValidatedOrderInTx(
    tx: DbExecutor,
    input: {
      tenantId: string;
      orderId: string;
      studentId?: string | null;
      studentName: string;
      studentPhone?: string;
      pickupSlotId?: string | null;
      items: Array<{ menuItemId: string; quantity: number }>;
      now: string;
    }
  ): Promise<{
    subtotalPaise: number;
    taxPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    gstRateBps: number;
    totalPaise: number;
    pickupSlotLabel: string | null;
  }> {
    let pickupSlotLabel: string | null = null;
    if (input.pickupSlotId) {
      const slotRes = await tx.query<{ id: string; label: string }>(
        `UPDATE pickup_slots
         SET booked_count = booked_count + 1
         WHERE id = $1 AND tenant_id = $2 AND is_active = $3 AND booked_count < max_orders
         RETURNING id, label`,
        [input.pickupSlotId, input.tenantId, true]
      );
      if (slotRes.rowCount === 0) {
        const exists = await tx.query<{ id: string; is_active: boolean | number }>(
          'SELECT id, is_active FROM pickup_slots WHERE id = $1 AND tenant_id = $2',
          [input.pickupSlotId, input.tenantId]
        );
        if (exists.rowCount === 0) {
          throw new AppError(404, 'SLOT_NOT_FOUND', 'Pickup slot not found');
        }
        if (!exists.rows[0].is_active) {
          throw new AppError(409, 'SLOT_INACTIVE', 'Pickup slot is no longer active');
        }
        throw new AppError(409, 'SLOT_FULL', 'This pickup time slot is full. Please choose another slot.');
      }
      pickupSlotLabel = slotRes.rows[0].label;
    }

    const mergedMap = new Map<string, number>();
    for (const item of input.items) {
      mergedMap.set(item.menuItemId, (mergedMap.get(item.menuItemId) ?? 0) + item.quantity);
    }
    const requestedItems = Array.from(mergedMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([menuItemId, quantity]) => ({ menuItemId, quantity }));

    let subtotalPaise = 0;
    const lineItems: Array<{
      id: string;
      menuItemId: string;
      itemName: string;
      unitPricePaise: number;
      quantity: number;
      lineTotalPaise: number;
    }> = [];

    for (const reqItem of requestedItems) {
      const decRes = await tx.query<{
        id: string;
        name: string;
        price_paise: number;
        is_available: boolean | number;
        remaining_stock: number | null;
      }>(
        `UPDATE menu_items
         SET remaining_stock = CASE WHEN remaining_stock IS NOT NULL THEN remaining_stock - $1 ELSE NULL END,
             is_available = CASE WHEN remaining_stock IS NOT NULL AND remaining_stock - $1 <= 0 THEN $2 ELSE is_available END,
             updated_at = $3
         WHERE id = $4 AND tenant_id = $5 AND is_available = $6 AND (remaining_stock IS NULL OR remaining_stock >= $1)
         RETURNING id, name, price_paise, is_available, remaining_stock`,
        [reqItem.quantity, false, input.now, reqItem.menuItemId, input.tenantId, true]
      );

      if (decRes.rowCount === 0) {
        const checkRes = await tx.query<{
          id: string;
          name: string;
          is_available: boolean | number;
          remaining_stock: number | null;
        }>('SELECT id, name, is_available, remaining_stock FROM menu_items WHERE id = $1 AND tenant_id = $2', [
          reqItem.menuItemId,
          input.tenantId,
        ]);
        if (checkRes.rowCount === 0) {
          throw new AppError(404, 'MENU_ITEM_NOT_FOUND', `Menu item ${reqItem.menuItemId} not found`);
        }
        const row = checkRes.rows[0];
        if (!row.is_available || (row.remaining_stock !== null && Number(row.remaining_stock) === 0)) {
          throw new AppError(409, 'ITEM_SOLD_OUT', `${row.name} is currently sold out`);
        }
        throw new AppError(409, 'INSUFFICIENT_STOCK', `Only ${row.remaining_stock} left for ${row.name}`);
      }

      const menuRow = decRes.rows[0];
      const unitPrice = Number(menuRow.price_paise);
      const lineTotal = unitPrice * reqItem.quantity;
      subtotalPaise += lineTotal;

      lineItems.push({
        id: crypto.randomUUID(),
        menuItemId: menuRow.id,
        itemName: menuRow.name,
        unitPricePaise: unitPrice,
        quantity: reqItem.quantity,
        lineTotalPaise: lineTotal,
      });
    }

    const tenantCfg = await this.getTenantConfig(tx, input.tenantId);
    const gstRateBps = tenantCfg.gstRateBps;
    const taxPaise = gstRateBps > 0 ? Math.round((subtotalPaise * gstRateBps) / 10000) : 0;
    const cgstPaise = Math.floor(taxPaise / 2);
    const sgstPaise = taxPaise - cgstPaise;
    const totalPaise = subtotalPaise + taxPaise;

    await tx.execute(
      `INSERT INTO orders (
         id, tenant_id, student_id, student_name, student_phone, status,
         subtotal_paise, tax_paise, cgst_paise, sgst_paise, gst_rate_bps, total_paise,
         pickup_slot_id, pickup_slot_label, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, 'PENDING_PAYMENT', $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)`,
      [
        input.orderId,
        input.tenantId,
        input.studentId ?? null,
        input.studentName.trim(),
        input.studentPhone?.trim() ?? null,
        subtotalPaise,
        taxPaise,
        cgstPaise,
        sgstPaise,
        gstRateBps,
        totalPaise,
        input.pickupSlotId ?? null,
        pickupSlotLabel,
        input.now,
      ]
    );

    for (const li of lineItems) {
      await tx.execute(
        `INSERT INTO order_items (id, tenant_id, order_id, menu_item_id, item_name, unit_price_paise, quantity, line_total_paise)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          li.id,
          input.tenantId,
          input.orderId,
          li.menuItemId,
          li.itemName,
          li.unitPricePaise,
          li.quantity,
          li.lineTotalPaise,
        ]
      );
    }

    return { subtotalPaise, taxPaise, cgstPaise, sgstPaise, gstRateBps, totalPaise, pickupSlotLabel };
  }

  async createOrder(input: {
    tenantId?: string;
    studentId?: string | null;
    studentName: string;
    studentPhone?: string;
    pickupSlotId?: string | null;
    items: Array<{ menuItemId: string; quantity: number }>;
  }): Promise<OrderDto> {
    const tenantId = input.tenantId ?? DEFAULT_TENANT_ID;
    const orderId = crypto.randomUUID();
    const now = nowIso();

    const { totalPaise } = await this.db.withTenantTransaction(tenantId, (tx) =>
      this.insertValidatedOrderInTx(tx, {
        tenantId,
        orderId,
        studentId: input.studentId,
        studentName: input.studentName,
        studentPhone: input.studentPhone,
        pickupSlotId: input.pickupSlotId,
        items: input.items,
        now,
      })
    );

    let gatewayOrder;
    try {
      gatewayOrder = await this.paymentAdapter.createOrder({
        orderId,
        amountPaise: totalPaise,
        currency: 'INR',
        receipt: `ord_${orderId}`,
      });
    } catch (err) {
      await this.db.withTenantTransaction(tenantId, async (tx) => {
        const failNow = nowIso();
        await this.releaseOrderInventoryInTx(tx, tenantId, orderId, failNow);
        await tx.execute(
          `UPDATE orders SET status = 'CANCELLED', cancelled_at = $1, cancel_reason = 'Gateway init failed', updated_at = $1 WHERE id = $2 AND tenant_id = $3`,
          [failNow, orderId, tenantId]
        );
      });
      throw err;
    }

    await this.db.execute(
      `INSERT INTO payments (id, tenant_id, order_id, provider, gateway_order_id, amount_paise, currency, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'CREATED', $8, $9)`,
      [
        crypto.randomUUID(),
        tenantId,
        orderId,
        gatewayOrder.provider,
        gatewayOrder.gatewayOrderId,
        gatewayOrder.amountPaise,
        gatewayOrder.currency,
        now,
        now,
      ]
    );

    realtimeBus.publish({ type: 'menu.updated', timestamp: now });

    const order = await this.getOrderById(orderId, false, tenantId);
    if (order.payment && gatewayOrder.keyId) {
      order.payment.keyId = gatewayOrder.keyId;
    }
    return order;
  }

  async createCashOrder(input: {
    tenantId?: string;
    studentName: string;
    studentPhone?: string;
    pickupSlotId?: string | null;
    items: Array<{ menuItemId: string; quantity: number }>;
    staffUsername: string;
    tokenDateOverride?: string;
  }): Promise<OrderDto> {
    const tenantId = input.tenantId ?? DEFAULT_TENANT_ID;
    const orderId = crypto.randomUUID();
    const now = nowIso();
    const studentName = input.studentName.trim() || 'Walk-in Student';

    await this.db.withTenantTransaction(tenantId, async (tx) => {
      const totals = await this.insertValidatedOrderInTx(tx, {
        tenantId,
        orderId,
        studentName,
        studentPhone: input.studentPhone,
        pickupSlotId: input.pickupSlotId,
        items: input.items,
        now,
      });

      await tx.execute(
        `INSERT INTO payments (
           id, tenant_id, order_id, provider, gateway_order_id, gateway_payment_id,
           amount_paise, currency, status, raw_payload, created_at, updated_at
         )
         VALUES ($1, $2, $3, 'CASH', $4, $5, $6, 'INR', 'CAPTURED', $7, $8, $9)`,
        [
          crypto.randomUUID(),
          tenantId,
          orderId,
          `cash_ord_${orderId}`,
          `cash_pay_${orderId}`,
          totals.totalPaise,
          JSON.stringify({ method: 'CASH', collectedBy: input.staffUsername }),
          now,
          now,
        ]
      );

      await this.finalizePaidOrderInTx(tx, {
        tenantId,
        orderId,
        studentName,
        pickupSlotLabel: totals.pickupSlotLabel,
        subtotalPaise: totals.subtotalPaise,
        cgstPaise: totals.cgstPaise,
        sgstPaise: totals.sgstPaise,
        taxPaise: totals.taxPaise,
        gstRateBps: totals.gstRateBps,
        totalPaise: totals.totalPaise,
        now,
        tokenDateOverride: input.tokenDateOverride,
      });
    });

    const order = await this.getOrderById(orderId, true, tenantId);
    realtimeBus.publish({
      type: 'order.confirmed',
      orderId: order.id,
      status: order.status,
      tokenNo: order.tokenNo,
      timestamp: nowIso(),
    });
    realtimeBus.publish({ type: 'menu.updated', timestamp: now });
    return order;
  }

  async expirePendingOrders(olderThanMinutes = 15, tenantId = DEFAULT_TENANT_ID): Promise<number> {
    const expiredIds = await this.db.withTenantTransaction(tenantId, async (tx) => {
      const now = this.currentIso();
      let res: { rows: Array<{ id: string }> };
      if (olderThanMinutes <= 0) {
        res = await tx.query<{ id: string }>(
          `SELECT id FROM orders WHERE tenant_id = $1 AND status = 'PENDING_PAYMENT'`,
          [tenantId]
        );
      } else if (tx.dialect === 'postgres') {
        res = await tx.query<{ id: string }>(
          `SELECT id FROM orders
           WHERE tenant_id = $1 AND status = 'PENDING_PAYMENT'
             AND created_at < NOW() - ($2 * INTERVAL '1 minute')`,
          [tenantId, olderThanMinutes]
        );
      } else {
        res = await tx.query<{ id: string }>(
          `SELECT id FROM orders
           WHERE tenant_id = $1 AND status = 'PENDING_PAYMENT'
             AND datetime(created_at) < datetime('now', '-' || $2 || ' minutes')`,
          [tenantId, olderThanMinutes]
        );
      }

      for (const row of res.rows) {
        await this.releaseOrderInventoryInTx(tx, tenantId, row.id, now);
        await tx.execute(
          `UPDATE orders
           SET status = 'CANCELLED', cancelled_at = $1, cancel_reason = 'Order payment expired', updated_at = $1
           WHERE id = $2 AND tenant_id = $3 AND status = 'PENDING_PAYMENT'`,
          [now, row.id, tenantId]
        );
        await tx.execute(
          `UPDATE payments SET status = 'FAILED', updated_at = $1
           WHERE order_id = $2 AND tenant_id = $3 AND status = 'CREATED'`,
          [now, row.id, tenantId]
        );
      }
      return res.rows.map((r) => r.id);
    });

    for (const orderId of expiredIds) {
      await this.auditService?.record({
        tenantId,
        actorUsername: 'system',
        actorRole: 'SYSTEM',
        action: 'ORDER_EXPIRED',
        entityType: 'ORDER',
        entityId: orderId,
        details: { olderThanMinutes },
      });
    }
    if (expiredIds.length > 0) {
      realtimeBus.publish({ type: 'menu.updated', timestamp: this.currentIso() });
    }
    return expiredIds.length;
  }

  async confirmPayment(input: {
    tenantId?: string;
    gatewayOrderId: string;
    gatewayPaymentId: string;
    amountPaise?: number;
    rawPayload?: string;
    tokenDateOverride?: string;
  }): Promise<{ order: OrderDto; alreadyConfirmed: boolean }> {
    const result = await this.db.withTransaction(async (tx) => {
      const lockSuffix = tx.dialect === 'postgres' ? ' FOR UPDATE OF p, o' : '';
      const tenantFilter = input.tenantId ? ' AND p.tenant_id = $2' : '';
      const params: unknown[] = input.tenantId
        ? [input.gatewayOrderId, input.tenantId]
        : [input.gatewayOrderId];

      const lookup = await tx.query<{
        payment_id: string;
        tenant_id: string;
        order_id: string;
        provider: string;
        amount_paise: number;
        payment_status: string;
        gateway_payment_id: string | null;
        order_status: OrderStatus;
        refund_status: RefundStatus;
        stock_reserved: boolean | number;
        student_name: string;
        pickup_slot_label: string | null;
        subtotal_paise: number;
        cgst_paise: number;
        sgst_paise: number;
        tax_paise: number;
        gst_rate_bps: number;
        total_paise: number;
      }>(
        `SELECT p.id AS payment_id, p.tenant_id, p.order_id, p.provider, p.amount_paise, p.status AS payment_status,
                p.gateway_payment_id, o.status AS order_status, o.refund_status, o.stock_reserved,
                o.student_name, o.pickup_slot_label,
                o.subtotal_paise, o.cgst_paise, o.sgst_paise, o.tax_paise, o.gst_rate_bps, o.total_paise
         FROM payments p
         JOIN orders o ON o.id = p.order_id
         WHERE p.gateway_order_id = $1${tenantFilter}${lockSuffix}`,
        params
      );

      if (lookup.rowCount === 0) {
        throw new AppError(404, 'PAYMENT_ORDER_NOT_FOUND', 'Payment order not found');
      }

      const row = lookup.rows[0];

      const existingByPayId = await tx.query<{ order_id: string }>(
        'SELECT order_id FROM payments WHERE gateway_payment_id = $1',
        [input.gatewayPaymentId]
      );
      if (existingByPayId.rowCount > 0 && existingByPayId.rows[0].order_id !== row.order_id) {
        throw new AppError(409, 'DUPLICATE_PAYMENT_ID', 'Payment ID already linked to a different order');
      }

      if (input.amountPaise !== undefined && Number(input.amountPaise) !== Number(row.amount_paise)) {
        throw new AppError(
          400,
          'AMOUNT_MISMATCH',
          `Paid amount (${input.amountPaise}) does not match order amount (${row.amount_paise})`
        );
      }

      const now = this.currentIso();

      // Case (a): Late payment arriving after order expired or was already cancelled -> auto-refund idempotently
      if (row.order_status === 'CANCELLED') {
        if (row.refund_status === 'REFUNDED' || row.payment_status === 'REFUNDED') {
          return {
            tenantId: row.tenant_id,
            orderId: row.order_id,
            alreadyConfirmed: true,
            tokenNo: null as number | null,
            autoRefund: null as null | {
              reason: string;
              auditAction: string;
              gatewayPaymentId: string;
              amountPaise: number;
            },
          };
        }

        await tx.execute(
          `UPDATE payments
           SET status = 'CAPTURED', gateway_payment_id = $1, raw_payload = $2, updated_at = $3
           WHERE id = $4`,
          [input.gatewayPaymentId, input.rawPayload ?? null, now, row.payment_id]
        );
        await tx.execute(
          `UPDATE orders
           SET refund_status = 'PENDING', refund_amount_paise = $1, updated_at = $2
           WHERE id = $3 AND tenant_id = $4`,
          [Number(row.amount_paise), now, row.order_id, row.tenant_id]
        );

        return {
          tenantId: row.tenant_id,
          orderId: row.order_id,
          alreadyConfirmed: false,
          tokenNo: null as number | null,
          autoRefund: {
            reason: 'Late payment captured after order expired or cancelled',
            auditAction: 'PAYMENT_LATE_AUTO_REFUND',
            gatewayPaymentId: input.gatewayPaymentId,
            amountPaise: Number(row.amount_paise),
          },
        };
      }

      if (row.payment_status === 'CAPTURED' || row.order_status !== 'PENDING_PAYMENT') {
        return {
          tenantId: row.tenant_id,
          orderId: row.order_id,
          alreadyConfirmed: true,
          tokenNo: null as number | null,
          autoRefund: null,
        };
      }

      // Case (b): Check whether any item sold out or was manually marked unavailable before payment capture
      const stockLock = tx.dialect === 'postgres' ? ' FOR UPDATE OF m' : '';
      const orderItemsRes = await tx.query<{
        menu_item_id: string;
        item_name: string;
        quantity: number;
        is_available: boolean | number;
        manually_unavailable: boolean | number;
        remaining_stock: number | null;
      }>(
        `SELECT oi.menu_item_id, oi.item_name, oi.quantity, m.is_available, m.manually_unavailable, m.remaining_stock
         FROM order_items oi
         JOIN menu_items m ON m.id = oi.menu_item_id AND m.tenant_id = oi.tenant_id
         WHERE oi.order_id = $1 AND oi.tenant_id = $2
         ORDER BY oi.menu_item_id ASC${stockLock}`,
        [row.order_id, row.tenant_id]
      );

      const isReserved = !(row.stock_reserved === false || row.stock_reserved === 0);
      const soldOutItems: string[] = [];

      if (isReserved) {
        for (const item of orderItemsRes.rows) {
          if (item.manually_unavailable) {
            soldOutItems.push(item.item_name);
          }
        }
      } else {
        for (const item of orderItemsRes.rows) {
          const rem = item.remaining_stock !== null ? Number(item.remaining_stock) : null;
          if (
            item.manually_unavailable ||
            !item.is_available ||
            (rem !== null && rem < Number(item.quantity))
          ) {
            soldOutItems.push(item.item_name);
          }
        }
        if (soldOutItems.length === 0) {
          for (const item of orderItemsRes.rows) {
            await tx.execute(
              `UPDATE menu_items
               SET remaining_stock = CASE WHEN remaining_stock IS NOT NULL THEN remaining_stock - $1 ELSE NULL END,
                   is_available = CASE WHEN remaining_stock IS NOT NULL AND remaining_stock - $1 <= 0 THEN $2 ELSE is_available END,
                   updated_at = $3
               WHERE id = $4 AND tenant_id = $5`,
              [Number(item.quantity), false, now, item.menu_item_id, row.tenant_id]
            );
          }
          await tx.execute('UPDATE orders SET stock_reserved = $1 WHERE id = $2 AND tenant_id = $3', [
            true,
            row.order_id,
            row.tenant_id,
          ]);
        }
      }

      if (soldOutItems.length > 0) {
        await tx.execute(
          `UPDATE payments
           SET status = 'CAPTURED', gateway_payment_id = $1, raw_payload = $2, updated_at = $3
           WHERE id = $4`,
          [input.gatewayPaymentId, input.rawPayload ?? null, now, row.payment_id]
        );
        const reason = `Item sold out before payment captured (${soldOutItems.join(', ')})`;
        if (isReserved) {
          await this.releaseOrderInventoryInTx(tx, row.tenant_id, row.order_id, now);
        }
        await tx.execute(
          `UPDATE orders
           SET status = 'CANCELLED', cancelled_at = $1, cancel_reason = $2,
               refund_status = 'PENDING', refund_amount_paise = $3, updated_at = $1
           WHERE id = $4 AND tenant_id = $5`,
          [now, reason, Number(row.amount_paise), row.order_id, row.tenant_id]
        );
        await tx.execute(
          'UPDATE coupons SET invalidated_at = COALESCE(invalidated_at, $1) WHERE order_id = $2 AND tenant_id = $3',
          [now, row.order_id, row.tenant_id]
        );

        return {
          tenantId: row.tenant_id,
          orderId: row.order_id,
          alreadyConfirmed: false,
          tokenNo: null as number | null,
          autoRefund: {
            reason,
            auditAction: 'PAYMENT_SOLD_OUT_AUTO_REFUND',
            gatewayPaymentId: input.gatewayPaymentId,
            amountPaise: Number(row.amount_paise),
          },
        };
      }

      await tx.execute(
        `UPDATE payments
         SET status = 'CAPTURED', gateway_payment_id = $1, raw_payload = $2, updated_at = $3
         WHERE id = $4`,
        [input.gatewayPaymentId, input.rawPayload ?? null, now, row.payment_id]
      );

      const tokenNo = await this.finalizePaidOrderInTx(tx, {
        tenantId: row.tenant_id,
        orderId: row.order_id,
        studentName: row.student_name,
        pickupSlotLabel: row.pickup_slot_label,
        subtotalPaise: Number(row.subtotal_paise ?? row.total_paise),
        cgstPaise: Number(row.cgst_paise ?? 0),
        sgstPaise: Number(row.sgst_paise ?? 0),
        taxPaise: Number(row.tax_paise ?? 0),
        gstRateBps: Number(row.gst_rate_bps ?? 0),
        totalPaise: Number(row.total_paise),
        now,
        tokenDateOverride: input.tokenDateOverride,
      });

      return {
        tenantId: row.tenant_id,
        orderId: row.order_id,
        alreadyConfirmed: false,
        tokenNo,
        autoRefund: null,
      };
    });

    if (result.autoRefund) {
      const refundNow = this.currentIso();
      try {
        const refundRes = await this.paymentAdapter.refundPayment({
          gatewayPaymentId: result.autoRefund.gatewayPaymentId,
          amountPaise: result.autoRefund.amountPaise,
          reason: result.autoRefund.reason,
        });
        await this.db.execute(
          `UPDATE orders
           SET refund_status = 'REFUNDED', gateway_refund_id = $1, updated_at = $2
           WHERE id = $3 AND tenant_id = $4 AND refund_status != 'REFUNDED'`,
          [refundRes.refundId, refundNow, result.orderId, result.tenantId]
        );
        await this.db.execute(
          `UPDATE payments SET status = 'REFUNDED', updated_at = $1 WHERE order_id = $2 AND tenant_id = $3`,
          [refundNow, result.orderId, result.tenantId]
        );
        await this.auditService?.record({
          tenantId: result.tenantId,
          actorUsername: 'system',
          actorRole: 'SYSTEM',
          action: result.autoRefund.auditAction,
          entityType: 'ORDER',
          entityId: result.orderId,
          details: {
            reason: result.autoRefund.reason,
            gatewayOrderId: input.gatewayOrderId,
            gatewayPaymentId: input.gatewayPaymentId,
            gatewayRefundId: refundRes.refundId,
            amountPaise: result.autoRefund.amountPaise,
          },
        });
      } catch (err) {
        await this.db.execute(
          `UPDATE orders SET refund_status = 'FAILED', updated_at = $1 WHERE id = $2 AND tenant_id = $3`,
          [refundNow, result.orderId, result.tenantId]
        );
        await this.auditService?.record({
          tenantId: result.tenantId,
          actorUsername: 'system',
          actorRole: 'SYSTEM',
          action: `${result.autoRefund.auditAction}_FAILED`,
          entityType: 'ORDER',
          entityId: result.orderId,
          details: {
            reason: result.autoRefund.reason,
            error: err instanceof Error ? err.message : String(err),
          },
        });
        throw err;
      }

      const cancelledOrder = await this.getOrderById(result.orderId, false, result.tenantId);
      realtimeBus.publish({
        type: 'order.updated',
        orderId: cancelledOrder.id,
        status: cancelledOrder.status,
        tokenNo: cancelledOrder.tokenNo,
        timestamp: refundNow,
      });
      realtimeBus.publish({ type: 'menu.updated', timestamp: refundNow });
      return { order: cancelledOrder, alreadyConfirmed: false };
    }

    const order = await this.getOrderById(result.orderId, false, result.tenantId);
    if (!result.alreadyConfirmed) {
      realtimeBus.publish({
        type: 'order.confirmed',
        orderId: order.id,
        status: order.status,
        tokenNo: order.tokenNo,
        timestamp: this.currentIso(),
      });
    }
    return { order, alreadyConfirmed: result.alreadyConfirmed };
  }

  async markPaymentFailed(gatewayOrderId: string, rawPayload?: string): Promise<void> {
    const now = nowIso();
    await this.db.withTransaction(async (tx) => {
      const pRes = await tx.query<{ order_id: string; tenant_id: string; status: string }>(
        'SELECT order_id, tenant_id, status FROM payments WHERE gateway_order_id = $1',
        [gatewayOrderId]
      );
      if (pRes.rowCount === 0 || pRes.rows[0].status !== 'CREATED') return;

      await tx.execute(
        `UPDATE payments SET status = 'FAILED', raw_payload = $1, updated_at = $2
         WHERE gateway_order_id = $3 AND status = 'CREATED'`,
        [rawPayload ?? null, now, gatewayOrderId]
      );
      await this.releaseOrderInventoryInTx(tx, pRes.rows[0].tenant_id, pRes.rows[0].order_id, now);
      await tx.execute(
        `UPDATE orders SET status = 'CANCELLED', cancelled_at = $1, cancel_reason = 'Payment failed', updated_at = $1
         WHERE id = $2 AND status = 'PENDING_PAYMENT'`,
        [now, pRes.rows[0].order_id]
      );
    });
  }

  async cancelOrRefundOrder(input: {
    tenantId?: string;
    orderId: string;
    actorType: 'STUDENT' | 'STAFF' | 'ADMIN';
    reason?: string;
    studentId?: string;
    studentPhone?: string;
  }): Promise<{ order: OrderDto; alreadyCancelled: boolean }> {
    const tenantId = input.tenantId ?? DEFAULT_TENANT_ID;
    const reason =
      input.reason?.trim() ||
      (input.actorType === 'STUDENT' ? 'Cancelled by student' : 'Cancelled by staff');

    const txResult = await this.db.withTenantTransaction(tenantId, async (tx) => {
      const lockSuffix = tx.dialect === 'postgres' ? ' FOR UPDATE' : '';
      const ordRes = await tx.query<OrderRow>(
        `SELECT * FROM orders WHERE id = $1 AND tenant_id = $2${lockSuffix}`,
        [input.orderId, tenantId]
      );
      if (ordRes.rowCount === 0) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      }
      const ord = ordRes.rows[0];

      if (input.actorType === 'STUDENT' && input.studentId && ord.student_id && ord.student_id !== input.studentId) {
        throw new AppError(403, 'FORBIDDEN', 'You can only cancel your own orders');
      }

      if (ord.status === 'CANCELLED') {
        return {
          alreadyCancelled: true,
          needsGatewayRefund: false,
          provider: '',
          gatewayPaymentId: '',
          amountPaise: 0,
        };
      }

      if (input.actorType === 'STUDENT') {
        if (ord.status !== 'PENDING_PAYMENT' && ord.status !== 'PAID') {
          throw new AppError(
            409,
            'CANNOT_CANCEL_IN_PROGRESS',
            `Cannot cancel order once kitchen has started (${ord.status}). Ask counter staff for help.`
          );
        }
      } else if (ord.status === 'COLLECTED') {
        throw new AppError(409, 'ALREADY_COLLECTED', 'Cannot cancel or refund an already collected order');
      }

      const now = nowIso();
      const payRes = await tx.query<PaymentRow>(
        'SELECT * FROM payments WHERE order_id = $1 AND tenant_id = $2 LIMIT 1',
        [ord.id, tenantId]
      );
      const payment = payRes.rows[0];
      const wasCaptured = payment?.status === 'CAPTURED';
      const isCash = payment?.provider === 'CASH';

      const refundStatus: RefundStatus = !wasCaptured ? 'NONE' : isCash ? 'REFUNDED' : 'PENDING';
      const refundAmount = wasCaptured ? Number(payment.amount_paise) : 0;
      const cashRefundId = wasCaptured && isCash ? `cash_rfnd_${ord.id.slice(0, 12)}` : null;

      await tx.execute(
        `UPDATE orders
         SET status = 'CANCELLED', cancelled_at = $1, cancel_reason = $2,
             refund_status = $3, refund_amount_paise = $4, gateway_refund_id = $5, updated_at = $1
         WHERE id = $6 AND tenant_id = $7`,
        [now, reason, refundStatus, refundAmount, cashRefundId, ord.id, tenantId]
      );

      if (wasCaptured && isCash) {
        await tx.execute(
          `UPDATE payments SET status = 'REFUNDED', updated_at = $1 WHERE id = $2 AND tenant_id = $3`,
          [now, payment.id, tenantId]
        );
      }

      await tx.execute(
        'UPDATE coupons SET invalidated_at = COALESCE(invalidated_at, $1) WHERE order_id = $2 AND tenant_id = $3',
        [now, ord.id, tenantId]
      );
      await tx.execute(
        `UPDATE print_jobs
         SET status = 'FAILED', last_error = $1, updated_at = $2
         WHERE order_id = $3 AND tenant_id = $4 AND status = 'PENDING'`,
        [`Order cancelled: ${reason}`, now, ord.id, tenantId]
      );

      await this.releaseOrderInventoryInTx(tx, tenantId, ord.id, now);

      return {
        alreadyCancelled: false,
        needsGatewayRefund: Boolean(wasCaptured && !isCash && payment?.gateway_payment_id),
        provider: payment?.provider ?? '',
        gatewayPaymentId: payment?.gateway_payment_id ?? '',
        amountPaise: refundAmount,
      };
    });

    if (txResult.needsGatewayRefund) {
      const now = nowIso();
      try {
        const refundRes = await this.paymentAdapter.refundPayment({
          gatewayPaymentId: txResult.gatewayPaymentId,
          amountPaise: txResult.amountPaise,
          reason,
        });
        await this.db.execute(
          `UPDATE orders SET refund_status = 'REFUNDED', gateway_refund_id = $1, updated_at = $2 WHERE id = $3 AND tenant_id = $4`,
          [refundRes.refundId, now, input.orderId, tenantId]
        );
        await this.db.execute(
          `UPDATE payments SET status = 'REFUNDED', updated_at = $1 WHERE order_id = $2 AND tenant_id = $3`,
          [now, input.orderId, tenantId]
        );
      } catch (err) {
        await this.db.execute(
          `UPDATE orders SET refund_status = 'FAILED', updated_at = $1 WHERE id = $2 AND tenant_id = $3`,
          [now, input.orderId, tenantId]
        );
        throw err;
      }
    }

    const updated = await this.getOrderById(input.orderId, true, tenantId);
    if (!txResult.alreadyCancelled) {
      realtimeBus.publish({
        type: 'order.updated',
        orderId: updated.id,
        status: updated.status,
        tokenNo: updated.tokenNo,
        timestamp: nowIso(),
      });
      realtimeBus.publish({ type: 'menu.updated', timestamp: nowIso() });
    }
    return { order: updated, alreadyCancelled: txResult.alreadyCancelled };
  }

  private mapOrderRow(
    order: OrderRow,
    items: OrderItemDto[],
    coupons: CouponDto[],
    printJobs?: PrintJobDto[],
    payment?: PaymentRow
  ): OrderDto {
    const total = Number(order.total_paise);
    const subtotal = Number(order.subtotal_paise ?? 0) || total - Number(order.tax_paise ?? 0);
    return {
      id: order.id,
      tenantId: order.tenant_id,
      studentId: order.student_id ?? null,
      studentName: order.student_name,
      studentPhone: order.student_phone,
      status: order.status,
      subtotalPaise: subtotal,
      taxPaise: Number(order.tax_paise ?? 0),
      cgstPaise: Number(order.cgst_paise ?? 0),
      sgstPaise: Number(order.sgst_paise ?? 0),
      gstRateBps: Number(order.gst_rate_bps ?? 0),
      totalPaise: total,
      tokenDate: order.token_date,
      tokenNo: order.token_no !== null ? Number(order.token_no) : null,
      pickupSlotId: order.pickup_slot_id ?? null,
      pickupSlotLabel: order.pickup_slot_label ?? null,
      estimatedReadyAt: order.estimated_ready_at ? String(order.estimated_ready_at) : null,
      readyAt: order.ready_at ? String(order.ready_at) : null,
      cancelledAt: order.cancelled_at ? String(order.cancelled_at) : null,
      cancelReason: order.cancel_reason ?? null,
      refundStatus: (order.refund_status ?? 'NONE') as RefundStatus,
      refundAmountPaise: Number(order.refund_amount_paise ?? 0),
      gatewayRefundId: order.gateway_refund_id ?? null,
      createdAt: String(order.created_at),
      updatedAt: String(order.updated_at),
      paidAt: order.paid_at ? String(order.paid_at) : null,
      collectedAt: order.collected_at ? String(order.collected_at) : null,
      items,
      coupons,
      ...(printJobs ? { printJobs } : {}),
      ...(payment
        ? {
            payment: {
              provider: payment.provider,
              gatewayOrderId: payment.gateway_order_id,
              gatewayPaymentId: payment.gateway_payment_id,
              status: payment.status,
            },
          }
        : {}),
    };
  }

  async getOrderById(
    orderId: string,
    includePrintJobs = false,
    tenantId = DEFAULT_TENANT_ID
  ): Promise<OrderDto> {
    const orderRes = await this.db.query<OrderRow>(
      'SELECT * FROM orders WHERE id = $1 AND tenant_id = $2',
      [orderId, tenantId]
    );
    if (orderRes.rowCount === 0) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }
    const order = orderRes.rows[0];

    const [itemsRes, couponsRes, paymentRes, printJobsRes] = await Promise.all([
      this.db.query<OrderItemRow>(
        'SELECT * FROM order_items WHERE order_id = $1 AND tenant_id = $2 ORDER BY id ASC',
        [orderId, tenantId]
      ),
      this.db.query<CouponRow>(
        'SELECT * FROM coupons WHERE order_id = $1 AND tenant_id = $2 ORDER BY type ASC',
        [orderId, tenantId]
      ),
      this.db.query<PaymentRow>(
        'SELECT * FROM payments WHERE order_id = $1 AND tenant_id = $2 LIMIT 1',
        [orderId, tenantId]
      ),
      includePrintJobs
        ? this.db.query<PrintJobRow>(
            'SELECT * FROM print_jobs WHERE order_id = $1 AND tenant_id = $2 ORDER BY created_at ASC',
            [orderId, tenantId]
          )
        : Promise.resolve(null),
    ]);

    return this.mapOrderRow(
      order,
      itemsRes.rows.map(mapOrderItem),
      couponsRes.rows.map(mapCoupon),
      printJobsRes ? printJobsRes.rows.map(mapPrintJob) : undefined,
      paymentRes.rows[0]
    );
  }

  async listStudentOrders(
    studentId: string,
    phone: string,
    tenantId = DEFAULT_TENANT_ID
  ): Promise<OrderDto[]> {
    const res = await this.db.query<OrderRow>(
      `SELECT * FROM orders
       WHERE tenant_id = $1 AND (student_id = $2 OR student_phone = $3) AND status != 'PENDING_PAYMENT'
       ORDER BY created_at DESC
       LIMIT 30`,
      [tenantId, studentId, phone]
    );
    if (res.rowCount === 0) return [];
    const orderIds = res.rows.map((o) => o.id);
    const placeholders = orderIds.map((_, idx) => `$${idx + 1}`).join(', ');
    const [itemsRes, couponsRes] = await Promise.all([
      this.db.query<OrderItemRow>(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`, orderIds),
      this.db.query<CouponRow>(`SELECT * FROM coupons WHERE order_id IN (${placeholders})`, orderIds),
    ]);
    const itemsByOrder = new Map<string, OrderItemDto[]>();
    for (const r of itemsRes.rows) {
      const list = itemsByOrder.get(r.order_id) ?? [];
      list.push(mapOrderItem(r));
      itemsByOrder.set(r.order_id, list);
    }
    const couponsByOrder = new Map<string, CouponDto[]>();
    for (const r of couponsRes.rows) {
      const list = couponsByOrder.get(r.order_id) ?? [];
      list.push(mapCoupon(r));
      couponsByOrder.set(r.order_id, list);
    }
    return res.rows.map((o) =>
      this.mapOrderRow(o, itemsByOrder.get(o.id) ?? [], couponsByOrder.get(o.id) ?? [])
    );
  }

  async getPublicDisplayBoard(date?: string, tenantId = DEFAULT_TENANT_ID): Promise<{
    canteenName: string;
    tokenDate: string;
    nowPreparing: Array<{ tokenNo: number; studentName: string; pickupSlotLabel: string | null }>;
    readyForCollection: Array<{ tokenNo: number; studentName: string; pickupSlotLabel: string | null }>;
    estimatedWaitMinutes: number;
    updatedAt: string;
  }> {
    const tenantCfg = await this.getTenantConfig(this.db, tenantId);
    const tokenDate = date ?? getCanteenDateString(this.nowFn(), tenantCfg.timezone);
    const [ordersRes, estimate] = await Promise.all([
      this.db.query<{ token_no: number; student_name: string; status: OrderStatus; pickup_slot_label: string | null }>(
        `SELECT token_no, student_name, status, pickup_slot_label
         FROM orders
         WHERE tenant_id = $1 AND token_date = $2 AND status IN ('PAID', 'PREPARING', 'READY')
         ORDER BY token_no ASC`,
        [tenantId, tokenDate]
      ),
      this.getQueueEstimate(tenantId),
    ]);

    const nowPreparing: Array<{ tokenNo: number; studentName: string; pickupSlotLabel: string | null }> = [];
    const readyForCollection: Array<{ tokenNo: number; studentName: string; pickupSlotLabel: string | null }> = [];

    for (const row of ordersRes.rows) {
      if (row.token_no === null) continue;
      const entry = {
        tokenNo: Number(row.token_no),
        studentName: row.student_name.split(' ')[0] || 'Guest',
        pickupSlotLabel: row.pickup_slot_label ?? null,
      };
      if (row.status === 'READY') {
        readyForCollection.push(entry);
      } else {
        nowPreparing.push(entry);
      }
    }

    return {
      canteenName: tenantCfg.name,
      tokenDate,
      nowPreparing,
      readyForCollection,
      estimatedWaitMinutes: estimate.estimatedWaitMinutes,
      updatedAt: nowIso(),
    };
  }

  async listStaffQueue(date?: string, tenantId = DEFAULT_TENANT_ID): Promise<OrderDto[]> {
    const targetDate =
      date ?? getCanteenDateString(this.nowFn(), (await this.getTenantConfig(this.db, tenantId)).timezone);
    const ordersRes = await this.db.query<OrderRow>(
      `SELECT * FROM orders
       WHERE tenant_id = $1 AND token_date = $2 AND status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED')
       ORDER BY
         CASE status
           WHEN 'READY' THEN 1
           WHEN 'PREPARING' THEN 2
           WHEN 'PAID' THEN 3
           WHEN 'COLLECTED' THEN 4
           ELSE 5
         END ASC,
         token_no ASC`,
      [tenantId, targetDate]
    );

    if (ordersRes.rowCount === 0) return [];

    const orderIds = ordersRes.rows.map((o) => o.id);
    const placeholders = orderIds.map((_, idx) => `$${idx + 1}`).join(', ');

    const [itemsRes, couponsRes, jobsRes] = await Promise.all([
      this.db.query<OrderItemRow>(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`, orderIds),
      this.db.query<CouponRow>(`SELECT * FROM coupons WHERE order_id IN (${placeholders})`, orderIds),
      this.db.query<PrintJobRow>(
        `SELECT * FROM print_jobs WHERE order_id IN (${placeholders}) ORDER BY created_at DESC`,
        orderIds
      ),
    ]);

    const itemsByOrder = new Map<string, OrderItemDto[]>();
    for (const r of itemsRes.rows) {
      const list = itemsByOrder.get(r.order_id) ?? [];
      list.push(mapOrderItem(r));
      itemsByOrder.set(r.order_id, list);
    }

    const couponsByOrder = new Map<string, CouponDto[]>();
    for (const r of couponsRes.rows) {
      const list = couponsByOrder.get(r.order_id) ?? [];
      list.push(mapCoupon(r));
      couponsByOrder.set(r.order_id, list);
    }

    const jobsByOrder = new Map<string, PrintJobDto[]>();
    for (const r of jobsRes.rows) {
      const list = jobsByOrder.get(r.order_id) ?? [];
      list.push(mapPrintJob(r));
      jobsByOrder.set(r.order_id, list);
    }

    return ordersRes.rows.map((o) =>
      this.mapOrderRow(
        o,
        itemsByOrder.get(o.id) ?? [],
        couponsByOrder.get(o.id) ?? [],
        jobsByOrder.get(o.id) ?? []
      )
    );
  }

  async updateOrderStatus(
    orderId: string,
    nextStatus: 'PREPARING' | 'READY' | 'COLLECTED',
    tenantId = DEFAULT_TENANT_ID
  ): Promise<OrderDto> {
    if (nextStatus === 'COLLECTED') {
      return this.collectOrder({ orderId, tenantId });
    }

    const now = nowIso();
    const allowedPrev = nextStatus === 'PREPARING' ? ['PAID'] : ['PAID', 'PREPARING'];
    const placeholders = allowedPrev.map((_, idx) => `$${idx + 5}`).join(', ');
    const readySql = nextStatus === 'READY' ? ', ready_at = $2' : '';

    const res = await this.db.execute(
      `UPDATE orders SET status = $1, updated_at = $2${readySql}
       WHERE id = $3 AND tenant_id = $4 AND status IN (${placeholders})`,
      [nextStatus, now, orderId, tenantId, ...allowedPrev]
    );

    if (res.rowCount === 0) {
      const existing = await this.getOrderById(orderId, false, tenantId);
      throw new AppError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Cannot move order from ${existing.status} to ${nextStatus}`
      );
    }

    const updated = await this.getOrderById(orderId, false, tenantId);
    realtimeBus.publish({
      type: 'order.updated',
      orderId: updated.id,
      status: updated.status,
      tokenNo: updated.tokenNo,
      timestamp: now,
    });

    if (nextStatus === 'READY' && updated.studentPhone && updated.tokenNo && this.notificationAdapter) {
      const cfg = await this.getTenantConfig(this.db, tenantId);
      void this.notificationAdapter
        .sendOrderReady({
          tenantId,
          orderId: updated.id,
          phone: updated.studentPhone,
          studentName: updated.studentName,
          tokenNo: updated.tokenNo,
          canteenName: cfg.name,
          channel: 'SMS',
        })
        .catch(() => undefined);
    }

    return updated;
  }

  async collectOrder(input: {
    tenantId?: string;
    orderId?: string;
    tokenNo?: number;
    tokenDate?: string;
    qrCode?: string;
  }): Promise<OrderDto> {
    const tenantId = input.tenantId ?? DEFAULT_TENANT_ID;
    let targetOrderId = input.orderId;

    if (!targetOrderId && input.qrCode) {
      const qr = input.qrCode.trim();
      const couponRes = await this.db.query<{
        order_id: string;
        type: 'ORDER' | 'COLLECT';
        invalidated_at: string | null;
      }>('SELECT order_id, type, invalidated_at FROM coupons WHERE qr_code = $1 AND tenant_id = $2', [
        qr,
        tenantId,
      ]);
      if (couponRes.rowCount === 0) {
        throw new AppError(404, 'COUPON_NOT_FOUND', 'Invalid or unknown QR code');
      }
      if (couponRes.rows[0].invalidated_at) {
        throw new AppError(409, 'COUPON_INVALIDATED', 'This coupon has been cancelled/refunded and is invalid');
      }
      if (couponRes.rows[0].type !== 'COLLECT') {
        throw new AppError(
          400,
          'WRONG_COUPON_TYPE',
          'This is the KITCHEN COPY (ORDER) coupon. Please scan the STUDENT COPY (COLLECT) coupon.'
        );
      }
      targetOrderId = couponRes.rows[0].order_id;
    }

    if (!targetOrderId && input.tokenNo !== undefined) {
      const targetDate =
        input.tokenDate ?? getCanteenDateString(this.nowFn(), (await this.getTenantConfig(this.db, tenantId)).timezone);
      const ordRes = await this.db.query<{ id: string }>(
        'SELECT id FROM orders WHERE tenant_id = $1 AND token_date = $2 AND token_no = $3',
        [tenantId, targetDate, input.tokenNo]
      );
      if (ordRes.rowCount === 0) {
        throw new AppError(404, 'ORDER_NOT_FOUND', `Token #${input.tokenNo} not found for ${targetDate}`);
      }
      targetOrderId = ordRes.rows[0].id;
    }

    if (!targetOrderId) {
      throw new AppError(400, 'MISSING_IDENTIFIER', 'Provide orderId, qrCode, or tokenNo');
    }

    const now = nowIso();
    const updateRes = await this.db.execute(
      `UPDATE orders
       SET status = 'COLLECTED', collected_at = $1, updated_at = $1
       WHERE id = $2 AND tenant_id = $3 AND status = 'READY'`,
      [now, targetOrderId, tenantId]
    );

    if (updateRes.rowCount === 0) {
      const existing = await this.getOrderById(targetOrderId, false, tenantId);
      if (existing.status === 'COLLECTED') {
        throw new AppError(
          409,
          'ALREADY_COLLECTED',
          `Token #${existing.tokenNo ?? '?'} has already been collected`
        );
      }
      if (existing.status === 'CANCELLED') {
        throw new AppError(409, 'COUPON_INVALIDATED', 'Order was cancelled/refunded');
      }
      throw new AppError(
        409,
        'ORDER_NOT_READY',
        `Order is not ready for collection (current status: ${existing.status})`
      );
    }

    const collected = await this.getOrderById(targetOrderId, false, tenantId);
    realtimeBus.publish({
      type: 'order.updated',
      orderId: collected.id,
      status: collected.status,
      tokenNo: collected.tokenNo,
      timestamp: now,
    });
    return collected;
  }

  async lookupForVerification(queryText: string, tenantId = DEFAULT_TENANT_ID): Promise<OrderDto> {
    const trimmed = queryText.trim();
    if (/^\d+$/.test(trimmed)) {
      const tokenNo = Number(trimmed);
      const tokenDate = getCanteenDateString(
        this.nowFn(),
        (await this.getTenantConfig(this.db, tenantId)).timezone
      );
      const res = await this.db.query<{ id: string }>(
        'SELECT id FROM orders WHERE tenant_id = $1 AND token_date = $2 AND token_no = $3',
        [tenantId, tokenDate, tokenNo]
      );
      if (res.rowCount === 0) {
        throw new AppError(404, 'ORDER_NOT_FOUND', `Token #${tokenNo} not found for today (${tokenDate})`);
      }
      return this.getOrderById(res.rows[0].id, true, tenantId);
    }

    const couponRes = await this.db.query<{ order_id: string; type: 'ORDER' | 'COLLECT' }>(
      'SELECT order_id, type FROM coupons WHERE qr_code = $1 AND tenant_id = $2',
      [trimmed, tenantId]
    );
    if (couponRes.rowCount > 0) {
      return this.getOrderById(couponRes.rows[0].order_id, true, tenantId);
    }

    return this.getOrderById(trimmed, true, tenantId);
  }

  async reprintOrderCoupons(
    orderId: string,
    couponType?: 'ORDER' | 'COLLECT',
    tenantId = DEFAULT_TENANT_ID
  ): Promise<PrintJobDto[]> {
    const order = await this.getOrderById(orderId, false, tenantId);
    if (!order.tokenNo || !order.tokenDate || !order.paidAt) {
      throw new AppError(400, 'ORDER_NOT_PAID', 'Cannot print coupons for an unpaid order');
    }
    if (order.status === 'CANCELLED') {
      throw new AppError(409, 'ORDER_CANCELLED', 'Cannot reprint coupons for a cancelled order');
    }

    const targets = couponType
      ? order.coupons.filter((c) => c.type === couponType)
      : order.coupons;

    if (targets.length === 0) {
      throw new AppError(404, 'COUPON_NOT_FOUND', 'No matching coupons found for this order');
    }

    const tenantCfg = await this.getTenantConfig(this.db, tenantId);
    const now = nowIso();
    const createdJobIds: string[] = [];

    for (const coupon of targets) {
      const jobId = crypto.randomUUID();
      const payloadJson = buildPrintPayloadJson({
        canteenName: tenantCfg.name,
        gstNumber: tenantCfg.gstNumber,
        orderId: order.id,
        couponType: coupon.type,
        tokenDate: coupon.tokenDate,
        tokenNo: coupon.tokenNo,
        qrCode: coupon.qrCode,
        studentName: order.studentName,
        pickupSlotLabel: order.pickupSlotLabel,
        items: order.items,
        subtotalPaise: order.subtotalPaise,
        cgstPaise: order.cgstPaise,
        sgstPaise: order.sgstPaise,
        taxPaise: order.taxPaise,
        gstRateBps: order.gstRateBps,
        totalPaise: order.totalPaise,
        paidAt: order.paidAt,
      });

      const nextRetryExpr = this.db.dialect === 'postgres' ? 'NOW()' : '$8';
      await this.db.execute(
        `INSERT INTO print_jobs (
           id, tenant_id, order_id, coupon_id, coupon_type, idempotency_key, payload_json,
           status, attempts, max_attempts, next_retry_at, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', 0, 5, ${nextRetryExpr}, $8, $8)`,
        [jobId, tenantId, order.id, coupon.id, coupon.type, `reprint:${crypto.randomUUID()}`, payloadJson, now]
      );
      createdJobIds.push(jobId);
    }

    const placeholders = createdJobIds.map((_, i) => `$${i + 1}`).join(', ');
    const jobsRes = await this.db.query<PrintJobRow>(
      `SELECT * FROM print_jobs WHERE id IN (${placeholders})`,
      createdJobIds
    );
    realtimeBus.publish({ type: 'print_job.updated', orderId: order.id, timestamp: now });
    return jobsRes.rows.map(mapPrintJob);
  }

  async listPrintJobs(
    status?: 'PENDING' | 'PRINTING' | 'DONE' | 'FAILED',
    tenantId = DEFAULT_TENANT_ID
  ): Promise<PrintJobDto[]> {
    const sql = status
      ? 'SELECT * FROM print_jobs WHERE tenant_id = $1 AND status = $2 ORDER BY created_at DESC LIMIT 100'
      : 'SELECT * FROM print_jobs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 100';
    const res = status
      ? await this.db.query<PrintJobRow>(sql, [tenantId, status])
      : await this.db.query<PrintJobRow>(sql, [tenantId]);
    return res.rows.map(mapPrintJob);
  }

  async retryPrintJob(jobId: string, tenantId = DEFAULT_TENANT_ID): Promise<PrintJobDto> {
    const now = nowIso();
    const nextRetryExpr = this.db.dialect === 'postgres' ? 'NOW()' : '$1';
    const res = await this.db.execute(
      `UPDATE print_jobs
       SET status = 'PENDING', attempts = 0, next_retry_at = ${nextRetryExpr}, last_error = NULL, updated_at = $1
       WHERE id = $2 AND tenant_id = $3 AND status IN ('FAILED', 'PENDING')`,
      [now, jobId, tenantId]
    );
    if (res.rowCount === 0) {
      throw new AppError(404, 'PRINT_JOB_NOT_FOUND', 'Print job not found or not retryable');
    }
    const jobRes = await this.db.query<PrintJobRow>(
      'SELECT * FROM print_jobs WHERE id = $1 AND tenant_id = $2',
      [jobId, tenantId]
    );
    realtimeBus.publish({ type: 'print_job.updated', timestamp: now });
    return mapPrintJob(jobRes.rows[0]);
  }

  async getDailySummary(date?: string, tenantId = DEFAULT_TENANT_ID): Promise<{
    date: string;
    totalOrders: number;
    totalRevenuePaise: number;
    taxCollectedPaise: number;
    cancelledOrders: number;
    refundedPaise: number;
    countsByStatus: Record<string, number>;
    topItems: Array<{ itemName: string; quantity: number; revenuePaise: number }>;
    printStats: Record<string, number>;
  }> {
    const targetDate =
      date ?? getCanteenDateString(this.nowFn(), (await this.getTenantConfig(this.db, tenantId)).timezone);
    const ordersRes = await this.db.query<{
      status: string;
      total_paise: number;
      tax_paise: number;
      refund_amount_paise: number;
    }>(
      `SELECT status, total_paise, tax_paise, refund_amount_paise FROM orders
       WHERE tenant_id = $1 AND token_date = $2 AND status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED')`,
      [tenantId, targetDate]
    );

    const countsByStatus: Record<string, number> = {
      PAID: 0,
      PREPARING: 0,
      READY: 0,
      COLLECTED: 0,
      CANCELLED: 0,
    };
    let totalOrders = 0;
    let totalRevenuePaise = 0;
    let taxCollectedPaise = 0;
    let cancelledOrders = 0;
    let refundedPaise = 0;

    for (const row of ordersRes.rows) {
      countsByStatus[row.status] = (countsByStatus[row.status] ?? 0) + 1;
      if (row.status === 'CANCELLED') {
        cancelledOrders++;
        refundedPaise += Number(row.refund_amount_paise ?? 0);
      } else {
        totalOrders++;
        totalRevenuePaise += Number(row.total_paise);
        taxCollectedPaise += Number(row.tax_paise ?? 0);
      }
    }

    const itemsRes = await this.db.query<{
      item_name: string;
      qty: string | number;
      rev: string | number;
    }>(
      `SELECT oi.item_name, SUM(oi.quantity) AS qty, SUM(oi.line_total_paise) AS rev
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.tenant_id = $1 AND o.token_date = $2 AND o.status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED')
       GROUP BY oi.item_name
       ORDER BY qty DESC
       LIMIT 10`,
      [tenantId, targetDate]
    );

    const printRes = await this.db.query<{ status: string; cnt: string | number }>(
      `SELECT pj.status, COUNT(*) AS cnt
       FROM print_jobs pj
       JOIN orders o ON o.id = pj.order_id
       WHERE o.tenant_id = $1 AND o.token_date = $2
       GROUP BY pj.status`,
      [tenantId, targetDate]
    );

    const printStats: Record<string, number> = { PENDING: 0, PRINTING: 0, DONE: 0, FAILED: 0 };
    for (const row of printRes.rows) {
      printStats[row.status] = Number(row.cnt);
    }

    return {
      date: targetDate,
      totalOrders,
      totalRevenuePaise,
      taxCollectedPaise,
      cancelledOrders,
      refundedPaise,
      countsByStatus,
      topItems: itemsRes.rows.map((r) => ({
        itemName: r.item_name,
        quantity: Number(r.qty),
        revenuePaise: Number(r.rev),
      })),
      printStats,
    };
  }

  async getSalesReport(
    tenantId = DEFAULT_TENANT_ID,
    range: 'daily' | 'weekly' | 'monthly' = 'daily',
    anchorDate?: string
  ): Promise<{
    range: 'daily' | 'weekly' | 'monthly';
    fromDate: string;
    toDate: string;
    totalOrders: number;
    grossRevenuePaise: number;
    taxCollectedPaise: number;
    cancelledOrders: number;
    refundedPaise: number;
    paymentMethodSplit: Array<{ provider: string; count: number; amountPaise: number }>;
    peakHours: Array<{ hour: number; count: number }>;
    topItems: Array<{ itemName: string; quantity: number; revenuePaise: number }>;
  }> {
    const tenantCfg = await this.getTenantConfig(this.db, tenantId);
    const toDate = anchorDate ?? getCanteenDateString(this.nowFn(), tenantCfg.timezone);
    const d = new Date(`${toDate}T00:00:00Z`);
    const daysBack = range === 'monthly' ? 29 : range === 'weekly' ? 6 : 0;
    d.setUTCDate(d.getUTCDate() - daysBack);
    const fromDate = d.toISOString().slice(0, 10);

    const ordersRes = await this.db.query<{
      id: string;
      status: OrderStatus;
      total_paise: number;
      tax_paise: number;
      refund_amount_paise: number;
      paid_at: string | null;
    }>(
      `SELECT id, status, total_paise, tax_paise, refund_amount_paise, paid_at
       FROM orders
       WHERE tenant_id = $1 AND token_date >= $2 AND token_date <= $3
         AND status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED')`,
      [tenantId, fromDate, toDate]
    );

    let totalOrders = 0;
    let grossRevenuePaise = 0;
    let taxCollectedPaise = 0;
    let cancelledOrders = 0;
    let refundedPaise = 0;
    const hourBuckets = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));

    for (const row of ordersRes.rows) {
      if (row.status === 'CANCELLED') {
        cancelledOrders++;
        refundedPaise += Number(row.refund_amount_paise ?? 0);
      } else {
        totalOrders++;
        grossRevenuePaise += Number(row.total_paise);
        taxCollectedPaise += Number(row.tax_paise ?? 0);
        if (row.paid_at) {
          const dt = new Date(row.paid_at);
          // Convert to tenant's configured local timezone hour
          const hourStr = new Intl.DateTimeFormat('en-US', {
            timeZone: tenantCfg.timezone,
            hour: '2-digit',
            hour12: false,
          }).format(dt);
          const h = Number(hourStr) % 24;
          if (!Number.isNaN(h) && hourBuckets[h]) {
            hourBuckets[h].count++;
          }
        }
      }
    }

    const payRes = await this.db.query<{
      provider: string;
      cnt: string | number;
      amt: string | number;
    }>(
      `SELECT p.provider, COUNT(*) AS cnt, COALESCE(SUM(p.amount_paise), 0) AS amt
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       WHERE o.tenant_id = $1 AND o.token_date >= $2 AND o.token_date <= $3
         AND p.status IN ('CAPTURED', 'REFUNDED')
       GROUP BY p.provider`,
      [tenantId, fromDate, toDate]
    );

    const itemsRes = await this.db.query<{
      item_name: string;
      qty: string | number;
      rev: string | number;
    }>(
      `SELECT oi.item_name, SUM(oi.quantity) AS qty, SUM(oi.line_total_paise) AS rev
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.tenant_id = $1 AND o.token_date >= $2 AND o.token_date <= $3
         AND o.status IN ('PAID', 'PREPARING', 'READY', 'COLLECTED')
       GROUP BY oi.item_name
       ORDER BY qty DESC
       LIMIT 10`,
      [tenantId, fromDate, toDate]
    );

    return {
      range,
      fromDate,
      toDate,
      totalOrders,
      grossRevenuePaise,
      taxCollectedPaise,
      cancelledOrders,
      refundedPaise,
      paymentMethodSplit: payRes.rows.map((r) => ({
        provider: r.provider,
        count: Number(r.cnt),
        amountPaise: Number(r.amt),
      })),
      peakHours: hourBuckets,
      topItems: itemsRes.rows.map((r) => ({
        itemName: r.item_name,
        quantity: Number(r.qty),
        revenuePaise: Number(r.rev),
      })),
    };
  }

  async getOwnerAnalytics(tenantId = DEFAULT_TENANT_ID): Promise<{
    todayRevenuePaise: number;
    weekRevenuePaise: number;
    monthRevenuePaise: number;
    todayOrders: number;
    avgPrepMinutesActual: number | null;
    failedPrintsCount: number;
    cancelledOrdersCount: number;
    hourlyHeatmap: Array<{ hour: number; count: number }>;
    topItems: Array<{ itemName: string; quantity: number; revenuePaise: number }>;
    paymentSplit: Array<{ provider: string; count: number; amountPaise: number }>;
  }> {
    const tenantCfg = await this.getTenantConfig(this.db, tenantId);
    const today = getCanteenDateString(this.nowFn(), tenantCfg.timezone);
    const [daily, weekly, monthly, prepRes, failedPrintsRes] = await Promise.all([
      this.getSalesReport(tenantId, 'daily', today),
      this.getSalesReport(tenantId, 'weekly', today),
      this.getSalesReport(tenantId, 'monthly', today),
      this.db.query<{ paid_at: string; ready_at: string }>(
        `SELECT paid_at, ready_at FROM orders
         WHERE tenant_id = $1 AND paid_at IS NOT NULL AND ready_at IS NOT NULL
         ORDER BY created_at DESC LIMIT 200`,
        [tenantId]
      ),
      this.db.query<{ cnt: string | number }>(
        `SELECT COUNT(*) AS cnt FROM print_jobs WHERE tenant_id = $1 AND status = 'FAILED'`,
        [tenantId]
      ),
    ]);

    let prepTotalMs = 0;
    let prepCount = 0;
    for (const r of prepRes.rows) {
      const diff = new Date(r.ready_at).getTime() - new Date(r.paid_at).getTime();
      if (diff >= 0 && diff < 3 * 60 * 60 * 1000) {
        prepTotalMs += diff;
        prepCount++;
      }
    }

    return {
      todayRevenuePaise: daily.grossRevenuePaise,
      weekRevenuePaise: weekly.grossRevenuePaise,
      monthRevenuePaise: monthly.grossRevenuePaise,
      todayOrders: daily.totalOrders,
      avgPrepMinutesActual: prepCount > 0 ? Math.round((prepTotalMs / prepCount / 60000) * 10) / 10 : null,
      failedPrintsCount: Number(failedPrintsRes.rows[0]?.cnt ?? 0),
      cancelledOrdersCount: monthly.cancelledOrders,
      hourlyHeatmap: weekly.peakHours,
      topItems: monthly.topItems,
      paymentSplit: monthly.paymentMethodSplit,
    };
  }
}
