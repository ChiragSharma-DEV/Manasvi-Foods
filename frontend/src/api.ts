import {
  AuditLog,
  AuthUser,
  DailySummary,
  DisplayBoardData,
  MenuItem,
  Order,
  OwnerAnalytics,
  PickupSlot,
  PrintAgentInfo,
  PrintJob,
  SalesReport,
  StudentProfile,
  TenantPublic,
  TenantSettings,
} from './types';

const API_BASE = '/api';

export function formatRupees(paise: number): string {
  return `₹${(paise / 100).toFixed(paise % 100 === 0 ? 0 : 2)}`;
}

const ORDER_TOKENS_KEY = 'mf_order_tokens';

function saveOrderAccessToken(orderId: string, token: string): void {
  try {
    const map = JSON.parse(localStorage.getItem(ORDER_TOKENS_KEY) || '{}') as Record<string, string>;
    const entries = Object.entries(map).filter(([k]) => k !== orderId);
    entries.unshift([orderId, token]);
    localStorage.setItem(ORDER_TOKENS_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, 20))));
  } catch {
    // ignore storage errors
  }
}

function getOrderAccessToken(orderId: string): string | null {
  try {
    const map = JSON.parse(localStorage.getItem(ORDER_TOKENS_KEY) || '{}') as Record<string, string>;
    return map[orderId] ?? null;
  } catch {
    return null;
  }
}

function getCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let authTokenListener: ((token: string | null) => void) | null = null;

export function setAuthTokenListener(listener: ((token: string | null) => void) | null): void {
  authTokenListener = listener;
}

let refreshPromise: Promise<string | null> | null = null;

async function tryRefreshSession(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const csrf = getCookie('mf_csrf_token');
        const res = await fetch(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
          },
          body: '{}',
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { token?: string };
        if (data.token) {
          localStorage.setItem('canteen_auth_token', data.token);
          authTokenListener?.(data.token);
          return data.token;
        }
        return null;
      } catch {
        return null;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
  allowRefresh = true
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const csrf = getCookie('mf_csrf_token');
  if (csrf && options.method && options.method !== 'GET') {
    headers['X-CSRF-Token'] = csrf;
  }

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers, credentials: 'include' });
  if (res.status === 401 && allowRefresh && !path.startsWith('/auth/login') && !path.startsWith('/auth/refresh') && !path.startsWith('/student/')) {
    const newToken = await tryRefreshSession();
    if (newToken) {
      return request<T>(path, options, newToken, false);
    }
  }
  const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string } & T;
  if (!res.ok) {
    throw new ApiError(res.status, data.message || data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  health: () =>
    request<{
      status: string;
      nodeEnv?: string;
      dbDialect: string;
      paymentProvider: string;
      allowMockPayment?: boolean;
      canteenName: string;
      tenant?: TenantPublic | null;
    }>('/health'),

  getTenantSettings: (token: string) => request<{ tenant: TenantSettings }>('/tenant/settings', {}, token),

  updateTenantSettings: (
    token: string,
    patch: Partial<{
      name: string;
      logoUrl: string;
      brandColor: string;
      gstNumber: string;
      gstRateBps: number;
      avgPrepMinutes: number;
      printerConfig: { paperWidth: 58 | 80 };
      paymentKeys: { keyId: string; keySecret: string; webhookSecret: string } | null;
    }>
  ) => request<{ tenant: TenantSettings }>('/tenant/settings', { method: 'PATCH', body: JSON.stringify(patch) }, token),

  getPrintAgents: (token: string) => request<{ agents: PrintAgentInfo[] }>('/tenant/print-agents', {}, token),

  createPrintAgent: (token: string, body: { name: string; paperWidth?: 58 | 80 }) =>
    request<{ agent: PrintAgentInfo; apiKey: string }>(
      '/tenant/print-agents',
      { method: 'POST', body: JSON.stringify(body) },
      token
    ),

  listPlatformTenants: (token: string) => request<{ tenants: TenantSettings[] }>('/platform/tenants', {}, token),

  createPlatformTenant: (
    token: string,
    body: {
      slug: string;
      name: string;
      brandColor?: string;
      gstNumber?: string;
      gstRateBps?: number;
      ownerUsername: string;
      ownerPassword: string;
    }
  ) =>
    request<{ tenant: TenantSettings; printAgentKey: string }>(
      '/platform/tenants',
      { method: 'POST', body: JSON.stringify(body) },
      token
    ),

  getPrintAgentStatus: (token: string) =>
    request<{ online: boolean; agents: PrintAgentInfo[] }>('/staff/print-agent-status', {}, token),

  getSalesReport: (token: string, range: 'daily' | 'weekly' | 'monthly' = 'daily', date?: string) => {
    const qs = new URLSearchParams({ range });
    if (date) qs.set('date', date);
    return request<{ report: SalesReport }>(`/staff/reports?${qs.toString()}`, {}, token);
  },

  getOwnerAnalytics: (token: string) => request<{ analytics: OwnerAnalytics }>('/staff/analytics', {}, token),

  getDisplayBoard: () => request<DisplayBoardData>('/display'),

  getPickupSlots: () => request<{ slots: PickupSlot[] }>('/slots'),

  getQueueEstimate: () =>
    request<{ activeOrders: number; avgPrepMinutes: number; estimatedWaitMinutes: number }>('/orders/estimate'),

  getMenu: async (): Promise<{ items: MenuItem[]; fromCache: boolean }> => {
    const res = await fetch(`${API_BASE}/menu`, { credentials: 'include' });
    const data = (await res.json().catch(() => ({}))) as { items?: MenuItem[]; message?: string; error?: string };
    if (!res.ok) {
      throw new Error(data.message || data.error || `Request failed (${res.status})`);
    }
    return {
      items: data.items ?? [],
      fromCache: res.headers.get('X-From-Cache') === 'true',
    };
  },

  createMenuItem: (
    token: string,
    body: {
      name: string;
      description: string;
      category: string;
      pricePaise: number;
      isAvailable: boolean;
      isVeg?: boolean;
      isInstant?: boolean;
      dailyStockLimit?: number | null;
      lowStockThreshold?: number;
    }
  ) => request<{ item: MenuItem }>('/menu', { method: 'POST', body: JSON.stringify(body) }, token),

  updateMenuItem: (
    token: string,
    id: string,
    patch: Partial<{
      name: string;
      description: string;
      category: string;
      pricePaise: number;
      isAvailable: boolean;
      isVeg: boolean;
      isInstant: boolean;
      dailyStockLimit: number | null;
      remainingStock: number | null;
      lowStockThreshold: number;
    }>
  ) => request<{ item: MenuItem }>(`/menu/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }, token),

  resetDailyStock: (token: string) =>
    request<{ updatedCount: number }>('/menu/reset-stock', { method: 'POST' }, token),

  createOrder: async (
    body: {
      studentName: string;
      studentPhone?: string;
      pickupSlotId?: string | null;
      items: Array<{ menuItemId: string; quantity: number }>;
    },
    studentToken?: string | null
  ) => {
    const res = await request<{ order: Order; orderAccessToken?: string }>(
      '/orders',
      { method: 'POST', body: JSON.stringify(body) },
      studentToken
    );
    if (res.orderAccessToken) {
      saveOrderAccessToken(res.order.id, res.orderAccessToken);
    }
    return res;
  },

  getOrder: (id: string) => {
    const orderToken = getOrderAccessToken(id);
    return request<{ order: Order }>(`/orders/${id}`, {
      headers: orderToken ? { 'X-Order-Token': orderToken } : undefined,
    });
  },

  cancelOrderByStudent: (id: string, reason?: string, studentToken?: string | null) => {
    const orderToken = getOrderAccessToken(id);
    return request<{ order: Order; alreadyCancelled: boolean }>(
      `/orders/${id}/cancel`,
      {
        method: 'POST',
        headers: orderToken ? { 'X-Order-Token': orderToken } : undefined,
        body: JSON.stringify({ reason }),
      },
      studentToken
    );
  },

  markInstantOrderDone: (id: string, studentToken?: string | null) => {
    const orderToken = getOrderAccessToken(id);
    return request<{ order: Order }>(
      `/orders/${id}/handover`,
      {
        method: 'POST',
        headers: orderToken ? { 'X-Order-Token': orderToken } : undefined,
        body: '{}',
      },
      studentToken
    );
  },

  requestStudentOtp: (phone: string) =>
    request<{ status: string; devOtp?: string }>('/student/otp/request', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),

  verifyStudentOtp: (phone: string, otp: string, name?: string) =>
    request<{ student: StudentProfile; token: string }>('/student/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ phone, otp, name }),
    }),

  getStudentMe: (studentToken?: string | null) =>
    request<{ student: StudentProfile }>('/student/me', {}, studentToken, false),

  getStudentOrders: (studentToken?: string | null) =>
    request<{ orders: Order[] }>('/student/orders', {}, studentToken, false),

  logoutStudent: () => request<{ status: string }>('/student/logout', { method: 'POST' }, null, false),

  mockCompletePayment: (gatewayOrderId: string) =>
    request<{ order: Order; alreadyConfirmed: boolean }>('/payments/mock-complete', {
      method: 'POST',
      body: JSON.stringify({ gatewayOrderId }),
    }),

  confirmPayment: (body: { gatewayOrderId: string; gatewayPaymentId: string; signature: string }) =>
    request<{ order: Order; alreadyConfirmed: boolean }>('/payments/confirm', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  login: (username: string, password: string) =>
    request<{ token: string; csrfToken?: string; user: AuthUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  me: (token: string) => request<{ user: AuthUser }>('/auth/me', {}, token),

  logout: () => request<{ status: string }>('/auth/logout', { method: 'POST' }),

  getAuditLogs: (token: string, params?: { action?: string; actor?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.action) qs.set('action', params.action);
    if (params?.actor) qs.set('actor', params.actor);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return request<{ logs: AuditLog[]; total: number }>(`/staff/audit-logs${q ? `?${q}` : ''}`, {}, token);
  },

  getQueue: (token: string) => request<{ orders: Order[] }>('/staff/queue', {}, token),

  createCashOrder: (
    token: string,
    body: {
      studentName: string;
      studentPhone?: string;
      pickupSlotId?: string | null;
      items: Array<{ menuItemId: string; quantity: number }>;
    }
  ) => request<{ order: Order }>('/staff/orders/cash', { method: 'POST', body: JSON.stringify(body) }, token),

  updateOrderStatus: (token: string, orderId: string, status: 'PREPARING' | 'READY' | 'COLLECTED') =>
    request<{ order: Order }>(
      `/staff/orders/${orderId}/status`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
      token
    ),

  cancelRefundOrderByStaff: (token: string, orderId: string, reason?: string) =>
    request<{ order: Order; alreadyCancelled: boolean }>(
      `/staff/orders/${orderId}/cancel`,
      { method: 'POST', body: JSON.stringify({ reason }) },
      token
    ),

  verifyLookup: (token: string, query: string) =>
    request<{ order: Order }>(`/staff/verify?q=${encodeURIComponent(query)}`, {}, token),

  collectOrder: (token: string, body: { orderId?: string; qrCode?: string; tokenNo?: number }) =>
    request<{ order: Order }>('/staff/collect', { method: 'POST', body: JSON.stringify(body) }, token),

  reprintOrder: (token: string, orderId: string, couponType?: 'ORDER' | 'COLLECT') =>
    request<{ jobs: PrintJob[] }>(
      `/staff/orders/${orderId}/reprint`,
      { method: 'POST', body: JSON.stringify(couponType ? { couponType } : {}) },
      token
    ),

  getPrintJobs: (token: string, status?: string) =>
    request<{ jobs: PrintJob[] }>(
      `/staff/print-jobs${status ? `?status=${encodeURIComponent(status)}` : ''}`,
      {},
      token
    ),

  retryPrintJob: (token: string, jobId: string) =>
    request<{ job: PrintJob }>(`/staff/print-jobs/${jobId}/retry`, { method: 'POST' }, token),

  getSummary: (token: string) => request<{ summary: DailySummary }>('/staff/summary', {}, token),

  exportSalesCsv: async (token: string, range: string): Promise<Blob> => {
    const doFetch = (authToken: string) =>
      fetch(`${API_BASE}/staff/reports/export.csv?range=${encodeURIComponent(range)}`, {
        headers: { Authorization: `Bearer ${authToken}` },
        credentials: 'include',
      });
    let res = await doFetch(token);
    if (res.status === 401) {
      const refreshed = await tryRefreshSession();
      if (refreshed) {
        res = await doFetch(refreshed);
      }
    }
    if (!res.ok) {
      throw new ApiError(res.status, 'Failed to export CSV');
    }
    return res.blob();
  },
};
