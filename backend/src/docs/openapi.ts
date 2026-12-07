export function buildOpenApiSpec(serverUrl = 'http://localhost:4000') {
  return {
    openapi: '3.0.3',
    info: {
      title: 'Manasvi Foods — Canteen SaaS & Thermal Coupon API',
      version: '2.0.0',
      description:
        'Multi-tenant canteen ordering, atomic daily token generation, dual thermal coupon printing, GST billing, pickup slots, and analytics API.',
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        BearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        PrintAgentKey: { type: 'apiKey', in: 'header', name: 'X-Print-Agent-Key' },
      },
      parameters: {
        TenantSlugHeader: {
          name: 'X-Tenant-Slug',
          in: 'header',
          required: false,
          schema: { type: 'string', default: 'manasvi-foods' },
          description: 'Optional tenant slug for multi-tenant scoping (defaults to manasvi-foods)',
        },
      },
    },
    paths: {
      '/healthz': {
        get: { summary: 'Liveness probe', tags: ['Observability'], responses: { '200': { description: 'Alive' } } },
      },
      '/readyz': {
        get: {
          summary: 'Readiness probe (checks DB connectivity)',
          tags: ['Observability'],
          responses: { '200': { description: 'Ready' }, '503': { description: 'DB unavailable' } },
        },
      },
      '/metrics': {
        get: {
          summary: 'Prometheus / JSON operational metrics',
          tags: ['Observability'],
          parameters: [{ name: 'format', in: 'query', schema: { type: 'string', enum: ['prometheus', 'json'] } }],
          responses: { '200': { description: 'Metrics output' } },
        },
      },
      '/api/health': {
        get: { summary: 'Public tenant & payment mode config', tags: ['Public'], responses: { '200': { description: 'OK' } } },
      },
      '/api/menu': {
        get: { summary: 'List tenant menu items', tags: ['Menu'], responses: { '200': { description: 'Menu items' } } },
        post: {
          summary: 'Create menu item (Manager/Owner)',
          tags: ['Menu'],
          security: [{ BearerAuth: [] }],
          responses: { '201': { description: 'Created' }, '403': { description: 'Forbidden' } },
        },
      },
      '/api/menu/{id}': {
        patch: {
          summary: 'Update menu item / stock / availability',
          tags: ['Menu'],
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'Updated' } },
        },
      },
      '/api/slots': {
        get: { summary: 'List active pickup time slots & remaining capacity', tags: ['Orders'], responses: { '200': { description: 'Slots list' } } },
      },
      '/api/display': {
        get: { summary: 'Public TV display board (Preparing & Ready tokens)', tags: ['Display'], responses: { '200': { description: 'Display data' } } },
      },
      '/api/orders/estimate': {
        get: { summary: 'Queue wait-time estimate', tags: ['Orders'], responses: { '200': { description: 'Estimate' } } },
      },
      '/api/orders': {
        post: {
          summary: 'Create order (atomic stock decrement + slot reservation + server pricing)',
          tags: ['Orders'],
          responses: { '201': { description: 'Order created' }, '409': { description: 'Slot full or sold out' } },
        },
      },
      '/api/orders/{id}': {
        get: {
          summary: 'Get order status, coupons, and GST breakup',
          tags: ['Orders'],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'Order details' }, '404': { description: 'Not found' } },
        },
      },
      '/api/orders/{id}/cancel': {
        post: {
          summary: 'Student cancel & refund before PREPARING (idempotent)',
          tags: ['Orders'],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'Cancelled/refunded' }, '409': { description: 'Already preparing' } },
        },
      },
      '/api/payments/confirm': {
        post: { summary: 'Verify client payment signature & confirm order', tags: ['Payments'], responses: { '200': { description: 'Confirmed' } } },
      },
      '/api/payments/webhook': {
        post: { summary: 'Razorpay HMAC-verified idempotent webhook', tags: ['Payments'], responses: { '200': { description: 'Processed' } } },
      },
      '/api/student/otp/request': {
        post: { summary: 'Request phone OTP for student sign-in', tags: ['Student'], responses: { '200': { description: 'OTP sent' } } },
      },
      '/api/student/otp/verify': {
        post: { summary: 'Verify student OTP & issue session token', tags: ['Student'], responses: { '200': { description: 'Signed in' } } },
      },
      '/api/student/orders': {
        get: { summary: 'List authenticated student order history', tags: ['Student'], responses: { '200': { description: 'Orders list' } } },
      },
      '/api/auth/login': {
        post: { summary: 'Staff/Manager/Owner/SuperAdmin login with lockout & httpOnly refresh cookie', tags: ['Auth'], responses: { '200': { description: 'Logged in' }, '423': { description: 'Locked' } } },
      },
      '/api/auth/refresh': {
        post: { summary: 'Rotate httpOnly refresh token & issue new access JWT', tags: ['Auth'], responses: { '200': { description: 'Refreshed' } } },
      },
      '/api/auth/logout': {
        post: { summary: 'Revoke refresh token & clear auth cookies', tags: ['Auth'], responses: { '200': { description: 'Logged out' } } },
      },
      '/api/staff/queue': {
        get: { summary: 'Live Kanban queue for today', tags: ['Staff'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Queue orders' } } },
      },
      '/api/staff/orders/cash': {
        post: { summary: 'Create cash order (atomic token + 2 coupons + print jobs)', tags: ['Staff'], security: [{ BearerAuth: [] }], responses: { '201': { description: 'Created' } } },
      },
      '/api/staff/orders/{id}/status': {
        patch: { summary: 'Move order PAID -> PREPARING -> READY -> COLLECTED', tags: ['Staff'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Updated' } } },
      },
      '/api/staff/orders/{id}/cancel': {
        post: { summary: 'Staff/Manager cancel & refund order + invalidate coupons', tags: ['Staff'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Refunded' } } },
      },
      '/api/staff/collect': {
        post: { summary: 'Atomic order collection by Student QR / Token # / Order ID', tags: ['Staff'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Collected' }, '409': { description: 'Already collected or invalidated' } } },
      },
      '/api/staff/reports': {
        get: { summary: 'Daily/Weekly/Monthly GST & sales report', tags: ['Reports'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Report' } } },
      },
      '/api/staff/reports/export.csv': {
        get: { summary: 'Download sales report as CSV', tags: ['Reports'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'CSV file' } } },
      },
      '/api/staff/analytics': {
        get: { summary: 'Owner analytics (revenue, rush-hour heatmap, avg prep time)', tags: ['Reports'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Analytics' } } },
      },
      '/api/staff/audit-logs': {
        get: { summary: 'View security & operations audit trail', tags: ['Admin'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Audit logs' } } },
      },
      '/api/tenant/settings': {
        get: { summary: 'Get canteen tenant settings', tags: ['SaaS Tenant'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Settings' } } },
        patch: { summary: 'Update branding, GST, prep time, encrypted payment keys', tags: ['SaaS Tenant'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Updated' } } },
      },
      '/api/platform/tenants': {
        get: { summary: 'List all canteen tenants (SUPER_ADMIN)', tags: ['Platform'], security: [{ BearerAuth: [] }], responses: { '200': { description: 'Tenants' } } },
        post: { summary: 'Provision a new canteen tenant (SUPER_ADMIN)', tags: ['Platform'], security: [{ BearerAuth: [] }], responses: { '201': { description: 'Created' } } },
      },
      '/api/print-agent/heartbeat': {
        post: { summary: 'Record per-tenant print agent heartbeat', tags: ['Print Agent'], security: [{ PrintAgentKey: [] }], responses: { '200': { description: 'OK' } } },
      },
      '/api/print-agent/jobs/claim': {
        post: { summary: 'Claim next pending print job for tenant', tags: ['Print Agent'], security: [{ PrintAgentKey: [] }], responses: { '200': { description: 'Job or null' } } },
      },
    },
  };
}

export function renderDocsHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Manasvi Foods API Docs (OpenAPI 3.0)</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.onload = function () {
      window.ui = SwaggerUIBundle({ url: '/api/openapi.json', dom_id: '#swagger-ui' });
    };
  </script>
</body>
</html>`;
}
