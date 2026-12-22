import { DbClient } from '../db/client.js';
import { DEFAULT_TENANT_ID } from '../db/migrations/001_saas_multitenant.js';
import { getCanteenDateString } from '../utils/time.js';
import { fetchTenantOrderConfig, OrderStatus } from './orderTypes.js';

export class OrderReportingService {
  constructor(
    private readonly db: DbClient,
    private readonly nowFn: () => Date = () => new Date()
  ) {}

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
      date ?? getCanteenDateString(this.nowFn(), (await fetchTenantOrderConfig(this.db, tenantId)).timezone);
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
    const tenantCfg = await fetchTenantOrderConfig(this.db, tenantId);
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
    const tenantCfg = await fetchTenantOrderConfig(this.db, tenantId);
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
