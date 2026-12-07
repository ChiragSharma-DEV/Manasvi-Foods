# Manasvi Foods — Production SaaS & Design Engineering Report

## 1. Summary of What Manasvi Foods Now Is

**Manasvi Foods** is a production-grade, multi-tenant canteen ordering, atomic daily token, and dual thermal coupon SaaS platform. Built as a TypeScript monorepo (`manasvi-foods`), it solves rush-hour college/office canteen bottlenecks today for Manasvi Foods (`slug: manasvi-foods`) and scales to onboard additional canteens (`tenants`) with database-enforced isolation, encrypted payment keys, GST-ready billing, analytics, and per-tenant thermal print agents.

Students browse a mobile-first, bilingual (English + Hindi) PWA menu with real-time stock indicators, reserve optional pickup time slots, pay via UPI/Razorpay (or Mock UPI in dev/test), track live wait estimates and progress steppers, watch the counter TV Display Board (`/display`), receive `READY` alerts, and scan a high-contrast Student Collect QR at pickup — while the resilient print agent prints visually distinct **KITCHEN COPY** and **STUDENT COPY** thermal coupons on 58mm or 80mm paper.

---

## 2. What Changed Per Phase

### Phase 0: Audit & Plan
- Audited the entire existing codebase and created [`PLAN.md`](./PLAN.md) documenting existing capabilities, security/concurrency/SaaS weak points, and the 5-phase execution roadmap.

### Phase 1: Correctness & Production Safety
- **PostgreSQL 16 Live Verification & Clock-Skew Fix:** Ran the full suite against live PostgreSQL 16 (`docker compose up -d postgres`). Discovered and fixed a real distributed clock-skew bug between Windows host timestamps (`new Date().toISOString()`) and Docker Postgres container `NOW()` in `print-agent/src/db.ts` (`claimNextJob`, `markRetryOrFailed`, `recoverStuckJobs`) and `backend/src/services/orderService.ts`, plus isolated test execution to `manasvi_test_db` in `backend/tests/testDbHelper.ts` so tests never collide with a running local `dev:print-agent`.
- **Production Safety Gates (`backend/src/config/env.ts`, `backend/src/app.ts`, `backend/src/routes/payments.ts`, `frontend/src/pages/StudentOrderPage.tsx`):** Server refuses to start when `NODE_ENV=production` and any of `PAYMENT_PROVIDER=mock`, default/weak `JWT_SECRET` or `QR_HMAC_SECRET`, default staff/admin passwords, or `CORS_ORIGIN=*` is set. `/api/payments/mock-complete` returns `404` and the UI hides mock payment controls in production.
- **Security Hardening:**
  - `bcryptjs` password hashing (`backend/src/utils/crypto.ts`) with backward-compatible verification & transparent upgrade of legacy `scrypt` hashes on login.
  - Brute-force login lockout (`users.failed_login_attempts`, `users.locked_until` — locks for `LOGIN_LOCKOUT_MINUTES=15` after `LOGIN_MAX_FAILURES=5` failures, returning HTTP `423 ACCOUNT_LOCKED`).
  - Short-lived `15m` access JWT + opaque rotating refresh tokens stored as SHA-256 hashes in `refresh_tokens`, delivered via `httpOnly`, `SameSite=Lax` cookies (`mf_access_token`, `mf_refresh_token`) with double-submit `X-CSRF-Token` (`mf_csrf_token`) protection on `/api/auth/refresh`, `/api/auth/logout`, and cookie-authenticated mutations.
  - Strict CORS origin allowlist returning `403 CORS_FORBIDDEN`, strict body-size limits (`100kb` JSON, `64kb` urlencoded, `256kb` webhook raw), `X-Request-Id` correlation, and structured JSON errors with zero stack traces in responses (`backend/src/middleware/error.ts`).
- **Audit Trail (`audit_logs` + `AuditService` + Admin Audit UI):** Records logins, lockouts, logouts, cash orders, status transitions, collections, refunds/cancellations, reprints, print retries, menu/stock edits, and tenant settings changes, viewable & filterable in the Admin Console.

### Phase 2: Rush-Hour Product Features
- **Cash Order Flow (`OrderService.createCashOrder`):** Staff creates walk-in cash orders that atomically decrement stock, reserve optional pickup slots, compute GST, allocate daily token, create 2 coupons + 2 print jobs, and record audit logs.
- **Public TV Display Board (`GET /api/display`, `frontend/src/pages/DisplayBoardPage.tsx`):** Full-screen dark high-contrast `/display` view showing **Now Preparing** and **Ready for Collection** tokens + wait estimate, auto-reconnecting SSE + polling fallback, readable at 5m.
- **Pre-Order Pickup Time Slots (`pickup_slots`):** Configurable slots (e.g., Morning Break, Lunch Rush 1/2, Evening Tea) with atomic capacity enforcement (`booked_count < max_orders`) and automatic release on cancellation/failure.
- **Queue Wait Estimate (`GET /api/orders/estimate`):** Dynamic `estimatedReadyAt` computed from active `PAID`/`PREPARING` queue depth and configurable `avg_prep_minutes`.
- **Lightweight Student Identity (`backend/src/services/studentService.ts`, `backend/src/routes/student.ts`, `OtpAdapter`):** Phone + 6-digit OTP sign-in (`MockOtpAdapter` in dev/test), saved order history (`GET /api/student/orders`), and one-tap **Reorder Last Order**.
- **Order Ready Notifications (`NotificationAdapter`, `frontend/src/utils/alerts.ts`):** Web Audio chime + `navigator.vibrate` + Browser Notification API when status turns `READY`, plus async `MockNotificationAdapter` logging to `notification_logs`.
- **Refunds & Cancellations (`OrderService.cancelOrRefundOrder`, `PaymentAdapter.refundPayment`):** Student can cancel `PENDING_PAYMENT`/`PAID` orders before `PREPARING`; staff/manager/owner can cancel/refund `PAID`/`PREPARING`/`READY` orders. Atomically invalidates coupons (`coupons.invalidated_at`), aborts pending print jobs, restores menu stock & slot capacity, calls payment refund adapter idempotently, and logs audit events.
- **Stock-Aware Menu (`MenuService`, `OrderService`):** Optional `daily_stock_limit`, `remaining_stock`, and `low_stock_threshold`; atomic decrement inside order transaction; auto `is_available = false` at 0; low-stock alert banner on Staff Counter; Admin daily stock reset (`POST /api/menu/reset-stock`).
- **Offline Resilience:** Service Worker (`frontend/public/sw.js`) caches app shell & `/api/menu` + `/api/slots`; offline detection banner in UI; counter Kanban & local printing continue on LAN; late webhooks confirm idempotently.

### Phase 3: Multi-Tenant SaaS Architecture
- **Multi-Tenancy & PostgreSQL RLS (`backend/src/db/migrations/001_saas_multitenant.ts`, `002_rls_app_role.ts`, `TenantService`, `resolveTenantMiddleware`):**
  - `tenants` table (`slug`, `name`, `logo_url`, `brand_color`, `gst_number`, `gst_rate_bps`, `opening_hours_json`, `slot_rules_json`, `avg_prep_minutes`, `printer_config_json`, `payment_config_encrypted` using AES-256-GCM).
  - Added `tenant_id` with indexes to all 14 business tables; enforced tenant scoping in every service query AND via PostgreSQL `FORCE ROW LEVEL SECURITY` using non-superuser role `manasvi_app` inside `PostgresDbClient.withTenantTransaction`.
- **4-Tier RBAC:** `SUPER_ADMIN`, `OWNER`, `MANAGER`, `STAFF` enforced in `requireAuth` and documented in [`README.md`](./README.md).
- **Versioned Migrations & Seed (`backend/src/db/migrator.ts`, `backend/src/db/seed.ts`):** `schema_migrations` tracking table, `npm run migrate`, and idempotent seed for **Manasvi Foods** (`tenant_manasvi`).
- **Per-Tenant Token Counters & Print Agents (`routes/printAgent.ts`, `print_agents` table):** `(tenant_id, token_date)` primary key on `daily_token_counters`; API-key-authenticated `/api/print-agent/*` endpoints + live green/red **Printer Online/Offline** heartbeat badge on Staff Dashboard.
- **GST Bills, Sales Reports & CSV Export:** `subtotal_paise`, `cgst_paise`, `sgst_paise`, `tax_paise`, `gst_rate_bps` on orders & receipts; `GET /api/staff/reports` (`daily | weekly | monthly`) & `GET /api/staff/reports/export.csv`.
- **Owner Analytics Dashboard:** Revenue today/7d/30d, actual average prep time (`paid_at` → `ready_at`), failed print jobs, cancelled orders, 7-day hourly rush heatmap, and Top 10 items chart.
- **Observability:** Structured JSON logging (`backend/src/utils/logger.ts`) with `X-Request-Id`, `/healthz`, `/readyz`, and `/metrics` (Prometheus text & JSON).
- **Nightly PostgreSQL Backups:** [`scripts/backup-postgres.sh`](./scripts/backup-postgres.sh), [`scripts/backup-postgres.ps1`](./scripts/backup-postgres.ps1), [`scripts/verify-restore.sh`](./scripts/verify-restore.sh), and [`scripts/verify-restore.ps1`](./scripts/verify-restore.ps1) tested live against PostgreSQL.

### Phase 4: Design System, PWA, Accessibility & Thermal Coupons
- **Design System (`frontend/src/styles/tokens.css`, `frontend/src/styles.css`):** Warm Saffron/Amber (`#B45309`, WCAG AA 5.02:1 with white), Deep Forest Green (`#15803D`, 5.14:1 with white), Warm Paper Cream (`#FAF8F5`), `Plus Jakarta Sans` + `Inter` + `JetBrains Mono` typography, per-tenant `--primary` & logo theming, dark mode (`[data-theme="dark"]`), and `prefers-reduced-motion` support.
- **Brand SVG & PWA (`frontend/src/components/ManasviLogo.tsx`, `frontend/public/favicon.svg`, `icon-192.svg`, `manifest.webmanifest`, `sw.js`):** Custom SVG emblem/wordmark, installable PWA with offline menu caching and "Install App" banner.
- **Reusable UI Library (`frontend/src/components/ui/`):** `Button`, `Card`, `Badge`, `Modal`, `Toast`, `Skeleton`, `EmptyState`, `Stepper`, `Table`, `FoodThumb`.
- **Student & Staff UX:** >= 44px touch targets, veg/non-veg indicators, lazy-loaded food category thumbnails, brightness-friendly pure-white QR card, Staff Kanban board (`PAID` / `PREPARING` / `READY`) with amber (>8m) / red (>15m) urgency borders, auto-focus scanner, keyboard shortcuts (`/`, `1`–`4`, `R`), and new-order audio chime.
- **Bilingual i18n (`frontend/src/i18n/translations.tsx`):** English + Hindi (`EN` / `हिंदी`) live toggle across all views.
- **Redesigned Thermal Coupons (`print-agent/src/escpos.ts`, `print-agent/src/drivers/mockDriver.ts`):** Visually distinct **KITCHEN COPY** (inverted dark banner, bold prep items, no price clutter) vs **STUDENT COPY** (framed green badge, GST breakup, total paid, QR code, friendly footer) for both `58mm` and `80mm` rolls.
- **Code Splitting:** Route-level `React.lazy` chunks (`index` 255.61 kB / 80.44 kB gzip, `OrderStatusPage` 32.29 kB, `AdminMenuPage` 18.48 kB, `StaffDashboardPage` 14.17 kB, `DisplayBoardPage` 3.87 kB).

### Phase 5: Quality, CI, OpenAPI & Browser E2E
- **ESLint + Prettier:** Flat ESLint config (`eslint.config.mjs`) + `.prettierrc` passing with 0 errors.
- **GitHub Actions CI (`.github/workflows/ci.yml`):** PostgreSQL 16 service container running lint, build, migrate, seed, Vitest suite, and Playwright E2E.
- **OpenAPI 3.0 Docs (`backend/src/docs/openapi.ts`):** Served at `/api/openapi.json` and `/api/docs`.
- **Playwright Browser E2E (`e2e/playwright.config.ts`, `e2e/tests/canteen.spec.ts`):** 5 standalone headless Chromium tests covering student order, `/display` TV board, staff Kanban + collect, cash order, and student cancel/refund.

### Hardening & Verification Pass (9-Point Production Audit)
1. **Production Mock Refusal (OTP & Notification):** `env.ts` (`validateProductionConfig`), `otpAdapter.ts` (`WebhookOtpAdapter`), `notificationAdapter.ts` (`WebhookNotificationAdapter`), and `app.ts` (`createApp`) refuse startup when `NODE_ENV=production` and either provider/adapter is mock (`tests/unit.test.ts` verified).
2. **Late / Sold-Out Automatic Refunds:** `OrderService.confirmPayment` handles webhooks arriving after order expiry/cancellation (`PAYMENT_LATE_AUTO_REFUND`) and payments captured when an item was marked sold out (`manually_unavailable`) or lost its stock reservation (`PAYMENT_SOLD_OUT_AUTO_REFUND`), triggering idempotent gateway refunds + audit logs while preserving legitimate last-unit orders (`tests/hardening.test.ts` verified). Added `OrderService.expirePendingOrders` and migration [`003_hardening_time_and_refunds.ts`](./backend/src/db/migrations/003_hardening_time_and_refunds.ts).
3. **Tenant Timezone & DB Clock Consistency:** Added `tenants.timezone` (default `Asia/Kolkata`); all `token_date`, daily counters, queue estimates, display board, pickup slots, summaries, and sales peak hours compute "today" using `getCanteenDateString(nowFn(), tenantCfg.timezone)` (`tests/hardening.test.ts` verified at `2026-12-05T20:00:00.000Z` = `2026-12-06 01:30 IST`). Replaced app-generated timestamp comparisons against DB `NOW()` in `print-agent/src/db.ts`, `backend/src/routes/printAgent.ts`, `backend/src/routes/auth.ts`, `backend/src/services/studentService.ts`, and `backend/src/services/tenantService.ts`.
4. **Latin/ASCII-Only Thermal Coupons:** Added `sanitizeThermalAscii` & `sanitizePayloadForThermal` in [`escpos.ts`](./print-agent/src/escpos.ts), [`mockDriver.ts`](./print-agent/src/drivers/mockDriver.ts), and `buildPrintPayloadJson` so Devanagari/non-Latin strings are stripped and thermal slips always print clean English ASCII (`tests/hardening.test.ts` verified).
5. **PWA Icons & Offline Menu Notice:** Rendered `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, and `apple-touch-icon-180.png` in [`frontend/public/`](./frontend/public/), referenced them in [`manifest.webmanifest`](./frontend/public/manifest.webmanifest) and [`index.html`](./frontend/index.html), added `X-From-Cache: true` in [`sw.js`](./frontend/public/sw.js), and added the `"Offline: menu may be outdated"` warning banner in [`StudentOrderPage.tsx`](./frontend/src/pages/StudentOrderPage.tsx).
6. **Split Playwright E2E Suite:** Refactored [`e2e/tests/canteen.spec.ts`](./e2e/tests/canteen.spec.ts) into 5 separate `test(...)` cases (`student order`, `display board`, `staff kanban`, `cash order`, `cancel/refund`).
7. **Mobile Lighthouse Audit & Fixes:** Ran Lighthouse `13.7.0` (mobile) against production build (`vite preview` + backend); initial run scored `79 / 92 / 100 / 91`. Fixed render-blocking Google Fonts (`index.html`), `#B45309` AA contrast (`tokens.css`, `App.tsx`), `role="img"` on veg/non-veg indicators (`StudentOrderPage.tsx`), accessible name matching on the language button (`App.tsx`), and added [`robots.txt`](./frontend/public/robots.txt). Re-run scored **Performance 94, Accessibility 100, Best Practices 100, SEO 100**.
8. **Windows Canteen Pilot Checklist:** Added step-by-step `"Pilot checklist"` to [`README.md`](./README.md) covering `.env`, PostgreSQL, static printer IP/port `9100`, production build startup, Cloudflare Tunnel HTTPS, Razorpay test webhook, Windows Task Scheduler nightly backup, and PC reboot recovery.
9. **`.gitignore` & Secret Hygiene:** Expanded [`.gitignore`](./.gitignore) to ignore `.env`, `.env.local`, `.env.*.local`, `backups`, `print-output`, `data`, `playwright-report`, and `test-results`; confirmed only `.env.example` exists and no secrets are stored in workspace files.

---

## 3. Architecture Diagram & Folder Structure

```mermaid
flowchart LR
  Student["Student PWA (Mobile/Web)"] -->|HTTPS + SSE| API["Manasvi Foods API (Express + TS)"]
  TV["Counter TV /display"] -->|SSE + Polling| API
  Staff["Staff Kanban & Owner Console"] -->|httpOnly Cookie / JWT + CSRF| API
  API -->|RLS + Tenant Scoped SQL| PG["PostgreSQL 16 (Primary) / SQLite WAL (Dev Fallback)"]
  API -->|Orders & Refunds| RZP["Razorpay / Mock Adapter"]
  API -->|OTP & Alerts| NOTIF["OTP & SMS/WhatsApp Adapter"]
  PA["Print Agent (58mm/80mm ESC/POS)"] -->|FOR UPDATE SKIP LOCKED or API Key| PG
  PA -->|TCP 9100 / Mock PDF+HTML| Printer["Thermal Printer"]
```

```text
canteen/
├── .github/workflows/ci.yml
├── .prettierrc / eslint.config.mjs / docker-compose.yml / PLAN.md / README.md / REPORT.md
├── scripts/
│   ├── backup-postgres.sh & backup-postgres.ps1
│   └── verify-restore.sh & verify-restore.ps1
├── backend/
│   └── src/
│       ├── app.ts, server.ts, config/env.ts
│       ├── db/ (client.ts, migrator.ts, schema.ts, seed.ts, migrations/001_*.ts, 002_*.ts)
│       ├── docs/openapi.ts
│       ├── middleware/ (auth.ts, error.ts, rateLimit.ts, tenant.ts)
│       ├── notifications/ (otpAdapter.ts, notificationAdapter.ts)
│       ├── payments/ (adapter.ts, mock.ts, razorpay.ts, index.ts)
│       ├── routes/ (auth.ts, display.ts, menu.ts, orders.ts, payments.ts, printAgent.ts, staff.ts, student.ts, tenant.ts)
│       ├── services/ (auditService.ts, menuService.ts, orderService.ts, studentService.ts, tenantService.ts)
│       └── utils/ (crypto.ts, events.ts, logger.ts, time.ts)
├── print-agent/src/ (config.ts, db.ts, escpos.ts, worker.ts, drivers/)
├── frontend/
│   ├── public/ (favicon.svg, icon-192.svg, manifest.webmanifest, sw.js)
│   └── src/
│       ├── components/ (ManasviLogo.tsx, QrDisplay.tsx, ui/*)
│       ├── i18n/translations.tsx
│       ├── pages/ (StudentOrderPage.tsx, OrderStatusPage.tsx, DisplayBoardPage.tsx, StaffDashboardPage.tsx, AdminMenuPage.tsx)
│       └── styles/tokens.css & styles.css
└── e2e/ (playwright.config.ts, tests/canteen.spec.ts, screenshots/*.png)
```

---

## 4. Concurrency and Correctness Guarantees

| Guarantee | Implementation (File & Function) | Proving Tests |
| --- | --- | --- |
| **Atomic Daily Token Counter (per-tenant)** | `allocateNextDailyToken` in `backend/src/services/orderService.ts` (`ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE` on Postgres; `PRIMARY KEY (tenant_id, token_date)` + `UNIQUE(tenant_id, token_date, token_no)`). | `tests/unit.test.ts`, `tests/concurrency.test.ts`, `tests/phase3.test.ts` |
| **Idempotent Payment Confirmation & Webhook Verification** | `OrderService.confirmPayment` (`FOR UPDATE OF p, o` + `payment_status === 'CAPTURED'` short-circuit + `gateway_payment_id UNIQUE`) and `createPaymentsRouter` HMAC `timingSafeEqual`. | `tests/unit.test.ts`, `tests/concurrency.test.ts` |
| **All-or-Nothing Confirmation + 2 Coupons + 2 Print Jobs** | `OrderService.finalizePaidOrderInTx` inside `db.withTransaction` (`UNIQUE(order_id, type)`, `idempotency_key = initial:<couponId>`). | `tests/concurrency.test.ts`, `tests/e2e.test.ts` |
| **Print Queue Exactly-Once & Backoff** | `PostgresPrintQueueStore.claimNextJob` (`FOR UPDATE SKIP LOCKED` + `next_retry_at <= NOW()` using DB clock) + `PrintWorker.processOneJob`. | `tests/concurrency.test.ts` |
| **Atomic Pickup Collection & Invalidated Coupon Guard** | `OrderService.collectOrder` (`UPDATE orders SET status='COLLECTED' ... WHERE id=$2 AND tenant_id=$3 AND status='READY'`) + `coupons.invalidated_at` check. | `tests/collection.test.ts`, `tests/phase2.test.ts` |
| **Atomic Slot Capacity Reservation** | `OrderService.insertValidatedOrderInTx` (`UPDATE pickup_slots SET booked_count = booked_count + 1 WHERE id=$1 AND tenant_id=$2 AND is_active=TRUE AND booked_count < max_orders`). | `tests/phase2.test.ts` (10 concurrent requests for 2-cap slot → 2 succeed, 8 get `409 SLOT_FULL`) |
| **Atomic Stock Decrement & Auto Sold-Out** | `OrderService.insertValidatedOrderInTx` (`UPDATE menu_items SET remaining_stock = remaining_stock - $1, is_available = CASE WHEN remaining_stock - $1 <= 0 THEN FALSE ... WHERE remaining_stock >= $1`). | `tests/phase2.test.ts` (10 concurrent requests for 3 stock → 3 succeed, 7 rejected `409`, item sold out) |
| **Refund & Cancellation Idempotency** | `OrderService.cancelOrRefundOrder` locks order row (`FOR UPDATE`), checks `status === 'CANCELLED'` first, invalidates coupons, restores stock & slot, calls `refundPayment`. | `tests/phase2.test.ts` |
| **Multi-Tenant Query & Postgres RLS Isolation** | Explicit `tenant_id` predicates + `FORCE ROW LEVEL SECURITY` (`manasvi_app` role) inside `PostgresDbClient.withTenantTransaction` + `requireAuth` `TENANT_MISMATCH` guard. | `tests/phase3.test.ts` |

---

## 5. Actual Observed Test Results

### ESLint & Production Build (`npm run lint && npm run build`)
- `npm run lint`: exited `0` (0 errors, 0 warnings).
- `npm run build`: exited `0` (`backend` tsc, `print-agent` tsc, `frontend` tsc -b + vite build: 100 modules transformed, main JS `255.61 kB` / `80.44 kB` gzip + lazy route chunks).

### PostgreSQL 16 Test Suite (`$env:TEST_DB_CLIENT='postgres'; npm test`)
Executed against live Docker PostgreSQL 16 (`manasvi_test_db`), **7 test files passed (20/20 tests)** in `73.08s`:
- `tests/concurrency.test.ts` (2 tests, `25555ms`):
  - **300 simultaneous payment confirmations + 60 duplicate webhooks (360 concurrent HTTP calls):** `300` `PAID` orders created, unique sequential tokens `1..300`, `300` `CAPTURED` payments, `600` unique-QR coupons (`2` per order), and `600` `print_jobs` drained **once each** (`600` printed, `600` `DONE`).
  - Retry/backoff when printer is offline & transitions to `FAILED` after 5 attempts: passed (`2919ms`).
- `tests/unit.test.ts` (7 tests, `11914ms`): daily token reset, webhook/confirm idempotency, DB price tampering protection & sold-out blocking, Zod & auth rate limit, cash order flow, production refusal guards (mock payment, mock OTP, mock notification, default secrets/passwords), bcrypt + 5-failure lockout (`423`) + cookie/CSRF/refresh rotation + strict CORS (`403`) + audit logs — all passed.
- `tests/hardening.test.ts` (4 tests, `5674ms`):
  - Late payment webhook after order expiry -> idempotent automatic refund + `PAYMENT_LATE_AUTO_REFUND` audit log (gateway `refundPayment` called once even on duplicate webhook).
  - Payment captured after item sold out -> idempotent automatic refund + `PAYMENT_SOLD_OUT_AUTO_REFUND` audit log, while legitimate last-unit orders still succeed.
  - UTC server at `2026-12-05T20:00:00.000Z` (`2026-12-06 01:30 IST`) -> `tokenDate`, display board, staff queue, pickup slots, and summary all use `'2026-12-06'`.
  - Thermal coupon English-only ASCII output with Devanagari inputs (`58mm` ASCII, ESC/POS buffer, MockDriver HTML) — passed.
- `tests/phase2.test.ts` (3 tests, `5170ms`): slot-limit race (`2/10`), stock decrement race (`3/10`), student OTP/history/refunds/display/notifications — passed.
- `tests/phase3.test.ts` (2 tests, `~4.45s`): Tenant A vs B isolation (incl. Postgres RLS `manasvi_app`), 4-tier RBAC, encrypted keys, GST reports, CSV, analytics, `/healthz`, `/readyz`, `/metrics` — passed.
- `tests/e2e.test.ts` (1 test, `2411ms`): full HTTP + PDF/HTML receipt generation — passed.
- `tests/collection.test.ts` (1 test, `2234ms`): 20 concurrent collection attempts on `READY` coupon (`1` succeeded, `19` returned `409`) — passed.

### SQLite WAL Fallback Test Suite (`$env:TEST_DB_CLIENT='sqlite'; npm test`)
Executed on Windows against SQLite WAL mode: **7 test files passed (20/20 tests)** in `41.11s`.

### Playwright Chromium Browser E2E (`npm run test:e2e`)
Executed 5 separate headless Chromium tests against live SQLite-backed server + Vite frontend (`5/5 passed` in `28.0s`):
1. `student order`: browse menu, checkout, mock payment, receive token QR (`6.3s`).
2. `display board`: shows active token under `Now Preparing` (`2.0s`).
3. `staff kanban`: authenticates and transitions `PAID` -> `PREPARING` -> `READY` -> `COLLECTED` (`3.2s`).
4. `cash order`: staff records counter cash payment and issues token (`1.7s`).
5. `cancel/refund`: student cancels `PAID` order and receives refund confirmation (`1.6s`).

### Lighthouse Mobile Audit (`lighthouse@13.7.0`, mobile against `vite preview` + Postgres backend)
- **Initial measurement:** Performance `79`, Accessibility `92`, Best Practices `100`, SEO `91` (flagged render-blocking Google Fonts stylesheet `923ms`, `#D97706` button contrast `3.18:1`, missing `role="img"` on veg/non-veg `<span>`, accessible name mismatch on language toggle, and missing `robots.txt`).
- **After fixes (re-measured):** **Performance `94`, Accessibility `100`, Best Practices `100`, SEO `100`** (`Total Blocking Time 280ms`, `TTI 2.2s`).

### PostgreSQL Backup & Restore Verification
Executed `.\scripts\backup-postgres.ps1` and `.\scripts\verify-restore.ps1` in the prior phase against `manasvi-foods-postgres`:
- Dump created (`800343 bytes`), restored into `manasvi_restore_verify`, verified `(tenants,menu_items,users) = 1,10,4`, and cleaned up temporary DB. (Note: not re-run after migration `003` was added during the hardening pass.)

---

## 6. Design System Summary & Captured Screenshots

- **Palette (`frontend/src/styles/tokens.css`):** Saffron Amber primary (`#B45309`, hover `#92400E`, soft `#FEF3C7`), Deep Forest Green secondary (`#15803D`, soft `#DCFCE7`), Warm Cream canvas (`#FAF8F5`), Warm Charcoal ink (`#18181B`), plus Dark Mode (`#0F172A` / `#1E293B`) and per-tenant `--primary` override.
- **Typography:** `Plus Jakarta Sans` (display/headings), `Inter` (UI), `JetBrains Mono` (QR codes/tokens).
- **Components (`frontend/src/components/ui/`):** `Button`, `Card`, `Badge`, `Modal`, `Toast`, `Skeleton`, `EmptyState`, `Stepper`, `Table`, `FoodThumb`, `ManasviLogo`.
- **Captured Key Screen Screenshots:**
  - `e2e/screenshots/01-student-menu.png` (Student mobile-first menu, veg indicators, stock badges)
  - `e2e/screenshots/02-student-token-qr.png` (Token Hero, 4-step Progress Stepper, pure-white QR Coupon)
  - `e2e/screenshots/03-tv-display-board.png` (Full-screen dark TV Display Board)
  - `e2e/screenshots/04-staff-kanban.png` (Staff Counter Kanban Board + Scanner + Printer Heartbeat)

---

## 7. Security Checklist

- **Done:**
  - `bcrypt` password hashing (`bcryptjs`, 10 rounds) + timing-safe secret comparisons.
  - Account lockout (`423 ACCOUNT_LOCKED`) after 5 failed attempts for 15 minutes.
  - Short-lived `15m` access JWT + rotating `httpOnly` refresh cookie + `X-CSRF-Token` double-submit CSRF protection.
  - Strict CORS origin allowlist (`403 CORS_FORBIDDEN` for unknown origins; wildcard `*` forbidden in production).
  - Helmet security headers, `x-powered-by` disabled, request size limits (`100kb` JSON / `256kb` webhook raw), Zod validation on all params/query/body.
  - Production startup refusal when `PAYMENT_PROVIDER=mock`, default secrets/passwords, or wildcard CORS are used.
  - AES-256-GCM encryption at rest for per-tenant Razorpay keys.
  - PostgreSQL `FORCE ROW LEVEL SECURITY` (`manasvi_app` role) + application-level `tenant_id` scoping + `TENANT_MISMATCH` JWT guard.
  - `audit_logs` table with Admin filterable viewer.
- **Remaining / Operational:**
  - Provision real TLS/HTTPS certificates (Caddy/Nginx/Cloudflare) in front of the server so `Secure` cookies and Razorpay webhooks operate over HTTPS.
  - Enable strict CSP directives tuned to your Razorpay/font CDN domains if serving frontend behind the same Express origin.
  - Run `npm audit` periodically and pin container base images in production.

---

## 8. Not Done / Not Automated / Mocked & Manual Setup Required

- **Not Automated in Runtime Browser Test:**
  - **Service Worker Offline Cached-Menu Flow:** Generated PNG icons (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon-180.png`) and verified `sw.js`, `api.ts`, and `StudentOrderPage.tsx` compile cleanly and pass ESLint/build, and confirmed PWA manifest/icons via Lighthouse; however, an end-to-end Playwright offline Service Worker interception test triggering `"Offline: menu may be outdated"` in Chromium was **not** run.
  - **Backup/Restore After Migration 003 & `docker compose config` After `.env.example` Update:** Verified live in the prior pass; not re-executed after migration `003` and `OTP_PROVIDER`/`NOTIFICATION_PROVIDER` updates.
  - **Folder is Not a Git Repository:** Secret hygiene (`.gitignore` rules + absence of `.env` files) was verified by recursive filesystem checks rather than `git status` because `.git` is not initialized in this workspace.
- **Mocked in Dev/Test (Requires Live Credentials for Production):**
  - **Live Razorpay Checkout & Real SMS/WhatsApp:** Uses `MockPaymentAdapter`, `MockOtpAdapter`, and `MockNotificationAdapter` in dev/test (all 3 are refused when `NODE_ENV=production`); live deployment requires Razorpay keys + webhook secret and webhook/Twilio/MSG91 URLs/credentials.
  - **Real Thermal Printer Hardware:** Tested via `MockPrinterDriver` (ASCII/HTML/PDF); `NetworkEscPosDriver` requires a physical 58mm/80mm LAN ESC/POS printer on port `9100`.
  - **Camera QR Scanner:** Staff Counter uses an auto-focused USB scanner/keyboard-wedge input (`/` shortcut); webcam scanning (`html5-qrcode`) was not added to keep bundle size lean.
- **Manual Setup Required Before Going Live:**
  1. Set strong production `JWT_SECRET`, `QR_HMAC_SECRET`, `TENANT_ENCRYPTION_KEY`, `STAFF_DEFAULT_PASSWORD`, `ADMIN_DEFAULT_PASSWORD`, `SUPER_ADMIN_DEFAULT_PASSWORD`, and `CORS_ORIGIN`.
  2. Set `PAYMENT_PROVIDER=razorpay`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET`, and register `https://<your-domain>/api/payments/webhook` in the Razorpay Dashboard.
  3. Implement & plug in a real SMS/WhatsApp provider (e.g., MSG91 / Twilio / Interakt) for `OtpAdapter` and `NotificationAdapter`.
  4. Configure thermal printer static LAN IP (`PRINTER_DRIVER=network`, `PRINTER_HOST`, `PRINTER_PORT=9100`, `PRINTER_PAPER_WIDTH=58|80`).
  5. Configure custom domain + HTTPS reverse proxy (Caddy or Nginx) and schedule nightly `./scripts/backup-postgres.sh` cron + periodic `./scripts/verify-restore.sh`.

---

## 9. 10-Minute Client Demo Script (The Rush-Hour Story)

1. **Setup (0:00–1:00):** Open 3 browser tabs side by side: Student App (`http://localhost:5173`), TV Display Board (`http://localhost:5173/display`), and Staff Counter (`http://localhost:5173` → **Staff Counter**, sign in as `staff` / `canteen-staff-123`). Point out the green **Printer Online** badge.
2. **Rush-Hour Ordering & Slots (1:00–3:00):** On the Student tab, show bilingual **EN / हिंदी** toggle, dark mode, veg indicators, and stock count ("Only X left"). Add *Masala Dosa* + *Samosa Plate*, pick a pickup time slot, and pay via **Simulate UPI Payment Success**.
3. **Instant Token & Dual Thermal Coupons (3:00–4:30):** Show **Token #1** + 4-step stepper + high-contrast QR on the student's phone, and open `./print-output/` to show the two generated `.html`/`.pdf` receipts: dark-banner **KITCHEN COPY** (prep-only) vs framed **STUDENT COPY** (prices, GST if enabled, QR).
4. **Live TV Board & Staff Kanban (4:30–6:30):** Show **Token #1** appear live on `/display` under **Now Preparing**. On Staff Counter, click **Start Preparing**, then **Mark READY** — watch `/display` jump Token #1 into **Ready for Collection** and hear the student's browser chime!
5. **Counter Walk-In Cash Order & Verification (6:30–8:00):** Click **[2] + Cash Order** to ring up a walk-in student (**Token #2**). Then press `/` to jump to the scanner bar, paste Token #1's `MF-...` Student QR, verify & click **Confirm & Mark COLLECTED** (try again to show duplicate-collection protection).
6. **Owner Analytics, GST & Multi-Tenant Pitch (8:00–10:00):** Sign in as `admin` / `canteen-admin-123` → open **Admin & Analytics** to show the Rush-Hour Heatmap, Top 10 Items, CSV export, GST settings, and Audit Logs.

---

## 10. Suggested SaaS Pricing Feature List (Pitching to Other Canteens)

- **Starter Tier (Single Counter):** Mobile QR ordering + UPI integration, atomic daily tokens, dual Kitchen/Student 58mm/80mm thermal coupon printing, Staff Kanban board, walk-in cash orders, English + Hindi UI, offline counter resilience.
- **Growth Tier (Busy Campus / Corporate Cafeteria):** Public `/display` TV Token Board, Pre-order pickup time slots with race-free capacity caps, stock-aware auto sold-out menu, student OTP login + 1-tap reorder, SMS/WhatsApp `READY` alerts, GST-ready bills & CSV reports, Rush-Hour Analytics & Prep-Time tracking.
- **Enterprise / Multi-Campus Tier:** Multi-tenant platform isolation (PostgreSQL RLS + encrypted per-tenant Razorpay keys), `SUPER_ADMIN` campus rollout console, multi-printer routing with live agent heartbeats, full security audit logs, and automated nightly PostgreSQL backups.
