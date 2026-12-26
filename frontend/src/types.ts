export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'PREPARING'
  | 'READY'
  | 'COLLECTED'
  | 'CANCELLED';

export type RefundStatus = 'NONE' | 'PENDING' | 'REFUNDED' | 'FAILED';

export interface MenuItem {
  id: string;
  name: string;
  description: string;
  category: string;
  pricePaise: number;
  isAvailable: boolean;
  isVeg: boolean;
  isInstant?: boolean;
  dailyStockLimit: number | null;
  remainingStock: number | null;
  lowStockThreshold: number;
  imageUrl: string;
  isLowStock: boolean;
}

export interface PickupSlot {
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

export interface OrderItem {
  id: string;
  menuItemId: string;
  itemName: string;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  isInstant?: boolean;
}

export interface Coupon {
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

export interface PrintJob {
  id: string;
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
}

export type UserRole = 'SUPER_ADMIN' | 'OWNER' | 'MANAGER' | 'STAFF';

export interface Order {
  id: string;
  tenantId?: string;
  studentId: string | null;
  studentName: string;
  studentPhone: string | null;
  status: OrderStatus;
  subtotalPaise?: number;
  taxPaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  gstRateBps?: number;
  totalPaise: number;
  tokenDate: string | null;
  tokenNo: number | null;
  requiresCoupon?: boolean;
  instantStatus?: 'NONE' | 'PENDING' | 'DONE';
  instantCollectedAt?: string | null;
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
  items: OrderItem[];
  coupons: Coupon[];
  printJobs?: PrintJob[];
  payment?: {
    provider: string;
    gatewayOrderId: string;
    gatewayPaymentId: string | null;
    status: string;
    keyId?: string;
  };
}

export interface StudentProfile {
  id: string;
  phone: string;
  name: string;
}

export interface DisplayBoardData {
  canteenName: string;
  tokenDate: string;
  nowPreparing: Array<{ tokenNo: number; studentName: string; pickupSlotLabel: string | null }>;
  readyForCollection: Array<{ tokenNo: number; studentName: string; pickupSlotLabel: string | null }>;
  estimatedWaitMinutes: number;
  updatedAt: string;
}

export interface AuthUser {
  id: string;
  username: string;
  role: UserRole;
  tenantId: string;
}

export interface TenantPublic {
  id: string;
  slug: string;
  name: string;
  logoUrl: string;
  brandColor: string;
  gstNumber: string;
  gstRateBps: number;
  openingHours: { open: string; close: string };
  avgPrepMinutes: number;
}

export interface TenantSettings extends TenantPublic {
  slotRules: { maxOrdersPerSlot: number };
  printerConfig: { paperWidth: 58 | 80 };
  hasPaymentKeys: boolean;
  paymentKeyIdMasked: string | null;
  isActive: boolean;
}

export interface PrintAgentInfo {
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

export interface SalesReport {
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
}

export interface OwnerAnalytics {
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
}

export interface AuditLog {
  id: string;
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

export interface DailySummary {
  date: string;
  totalOrders: number;
  totalRevenuePaise: number;
  cancelledOrders: number;
  refundedPaise: number;
  countsByStatus: Record<string, number>;
  topItems: Array<{ itemName: string; quantity: number; revenuePaise: number }>;
  printStats: Record<string, number>;
}
