import { env } from '../config/env.js';
import { DbExecutor } from '../db/client.js';

export function sanitizeThermalText(text: string | undefined | null, fallback = ''): string {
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

export interface OrderRow {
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

export interface OrderItemRow {
  id: string;
  order_id: string;
  menu_item_id: string;
  item_name: string;
  unit_price_paise: number;
  quantity: number;
  line_total_paise: number;
}

export interface CouponRow {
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

export interface PrintJobRow {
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

export interface PaymentRow {
  id: string;
  order_id: string;
  provider: string;
  gateway_order_id: string;
  gateway_payment_id: string | null;
  amount_paise: number;
  status: string;
}

export interface PickupSlotRow {
  id: string;
  slot_date: string;
  label: string;
  start_time: string;
  end_time: string;
  max_orders: number;
  booked_count: number;
  is_active: boolean | number;
}

export interface TenantOrderConfig {
  name: string;
  timezone: string;
  gstNumber: string;
  gstRateBps: number;
  avgPrepMinutes: number;
}

export async function fetchTenantOrderConfig(
  txOrDb: DbExecutor,
  tenantId: string
): Promise<TenantOrderConfig> {
  const res = await txOrDb.query<{
    name: string;
    timezone: string | null;
    gst_number: string;
    gst_rate_bps: number;
    avg_prep_minutes: number;
  }>('SELECT name, timezone, gst_number, gst_rate_bps, avg_prep_minutes FROM tenants WHERE id = $1', [
    tenantId,
  ]);
  const row = res.rows[0];
  return {
    name: row?.name ?? env.CANTEEN_NAME,
    timezone: row?.timezone || env.CANTEEN_TIMEZONE || 'Asia/Kolkata',
    gstNumber: row?.gst_number ?? '',
    gstRateBps: Number(row?.gst_rate_bps ?? 0),
    avgPrepMinutes: Number(row?.avg_prep_minutes ?? 4),
  };
}

export function mapOrderItem(r: OrderItemRow): OrderItemDto {
  return {
    id: r.id,
    menuItemId: r.menu_item_id,
    itemName: r.item_name,
    unitPricePaise: Number(r.unit_price_paise),
    quantity: Number(r.quantity),
    lineTotalPaise: Number(r.line_total_paise),
  };
}

export function mapCoupon(r: CouponRow): CouponDto {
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

export function mapPrintJob(r: PrintJobRow): PrintJobDto {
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

export function mapSlot(r: PickupSlotRow): PickupSlotDto {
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
