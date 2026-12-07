# Manasvi Foods — Engineering & Product Upgrade Plan

## 1. Existing Codebase Audit

### What Exists Today
- **Monorepo** (`npm` workspaces):
  - `backend/`: Express + TypeScript REST & SSE API (`src/app.ts`, `src/server.ts`), dual DB client (`PostgresDbClient` with `pg` Pool and `SqliteWalDbClient` with `node:sqlite`), Zod env validation (`src/config/env.ts`), `OrderService` (`src/services/orderService.ts`), `MenuService` (`src/services/menuService.ts`), `PaymentAdapter` (`MockPaymentAdapter` + `RazorpayPaymentAdapter`), JWT auth (`STAFF`, `ADMIN`), rate limiting, Helmet, CORS.
  - `print-agent/`: Background worker (`src/worker.ts`) polling `print_jobs` (`FOR UPDATE SKIP LOCKED` on Postgres, `BEGIN IMMEDIATE` on SQLite), `escpos.ts` 58mm/80mm ESC/POS byte builder with native `GS ( k` QR codes, `MockPrinterDriver` (ASCII + HTML + PDF), `NetworkEscPosDriver` (TCP 9100).
  - `frontend/`: React 19 + Vite SPA (`StudentOrderPage`, `OrderStatusPage`, `StaffDashboardPage`, `AdminMenuPage`, `QrDisplay`), plain CSS (`styles.css`).
  - `backend/tests/`: Vitest suite (`unit.test.ts`, `concurrency.test.ts`, `collection.test.ts`, `e2e.test.ts`) currently targeting 300+60 concurrency on `testDbHelper.ts` (defaults to SQLite fallback when Postgres isn't reachable).

### Weak Points & Production Gaps Identified
1. **Database & Postgres Verification**:
   - Schema uses ad-hoc `CREATE TABLE IF NOT EXISTS` in `schema.ts` rather than versioned migrations.
   - Live PostgreSQL test execution was never verified; multi-statement DDL, `FOR UPDATE OF p, o` with pool contention under 360 simultaneous requests, and `pg` pool sizing need real Postgres verification.
2. **Security & Production Hardening**:
   - Password hashing uses `crypto.scryptSync` rather than `bcrypt`/`argon2`.
   - No brute-force login lockout per account/IP after repeated failed attempts.
   - Single long-lived `12h` JWT stored in `localStorage` with no refresh/httpOnly cookie flow or CSRF protection.
   - CORS origin check does a naive comma split without strict origin validation callback.
   - No `audit_logs` table or Admin audit viewer.
   - Missing structured JSON logs with request correlation IDs, `/healthz`, `/readyz`, and `/metrics`.
3. **Product Gaps (Rush Hour Operations)**:
   - No public `/display` TV token board.
   - No pre-order pickup time slots with atomic capacity enforcement.
   - No dynamic order wait-time estimate.
   - No student phone + OTP identity, order history, or one-tap reorder.
   - No `READY` notifications (sound/vibration/browser push/SMS-WhatsApp adapter).
   - No order cancellation or refund flow (student pre-prep cancel, staff refund, coupon invalidation, slot/stock restoration).
   - No stock-aware menu (daily quantity, atomic decrement, auto sold-out, low-stock alerts).
   - Frontend is not an installable PWA with offline menu caching.
4. **SaaS Architecture Gaps**:
   - Single-tenant only (`CANTEEN_NAME` env var). No `tenants` table, no `tenant_id` isolation or Postgres RLS, no encrypted per-tenant payment keys, no per-tenant token counters or print-agent API keys/heartbeats.
   - Roles limited to `STAFF` and `ADMIN` (needs `SUPER_ADMIN`, `OWNER`, `MANAGER`, `STAFF`).
   - No GST tax breakup on orders/receipts, no CSV export, no Owner analytics dashboard (charts, rush-hour heatmap, avg prep time).
   - No automated PostgreSQL backup + restore verification scripts.
5. **Brand, Design & Quality Gaps**:
   - Branded as "Campus Central Canteen" / `canteen-*` instead of **Manasvi Foods**.
   - Basic UI styling without a formal design token system, dark mode, i18n (English + Hindi), reusable component primitives, Kanban staff board with urgency timers & keyboard shortcuts, veg/non-veg indicators, or visually distinct Kitchen vs Student thermal coupons.
   - Missing ESLint, Prettier, GitHub Actions CI, OpenAPI/Swagger docs, and Playwright browser E2E tests.

---

## 2. Phased Execution Order

### Phase 1: Correctness & Production Safety (Highest Priority)
1. Start PostgreSQL via `docker compose up -d postgres` and run full Vitest suite (`TEST_DB_CLIENT=postgres`). Diagnose & fix any Postgres-specific issues (`pg.Pool` sizing, locks, SQL types, `ON CONFLICT`).
2. Verify 300 simultaneous payment confirmations + 60 duplicate webhooks against live PostgreSQL (unique tokens `1..300`, 1 order/payment, 2 coupons/order, 600 print jobs printed once).
3. Enforce strict production startup guards (`NODE_ENV=production` refuses `PAYMENT_PROVIDER=mock`, default secrets/passwords, and hides/disables `/mock-complete` and UI button).
4. Harden security: `bcryptjs` password hashing (with backwards-compatible verification if needed), login lockout after repeated failures, short-lived JWT + `httpOnly` refresh cookie + `/api/auth/refresh` & `/logout` + CSRF protection, strict CORS allowlist, request-size limits, structured error responses without stack traces in production, Zod validation everywhere.
5. Add `audit_logs` table and automatic logging across auth, orders, collections, reprints, cancellations/refunds, cash orders, and menu/settings edits, plus Admin Audit Log API & UI.
6. Rebrand core packages, Docker services, titles, and configs to **Manasvi Foods**.

### Phase 2: Rush-Hour Canteen Product Features
1. Enhance Cash Order flow (atomic token + 2 coupons + print jobs + stock + slot + GST + audit log).
2. Public Token Display Board (`/display`): full-screen TV view ("Now Preparing" & "Ready for Collection"), SSE + auto-reconnect, readable at 5m.
3. Pre-order pickup time slots (`pickup_slots`) with atomic DB reservation and release on cancel/failure.
4. Dynamic order wait-time estimate based on active queue depth and configurable prep time.
5. Lightweight student identity: phone + OTP (`OtpAdapter` + `MockOtpAdapter`), order history, one-tap reorder.
6. Notifications: `READY` alerts (in-page audio chime + vibration + Web Notification + pluggable `NotificationAdapter` for SMS/WhatsApp).
7. Refunds & cancellations: student cancel before `PREPARING`, staff cancel/refund after, `PaymentAdapter.refundPayment`, atomic coupon invalidation + stock/slot restore + audit trail.
8. Stock-aware menu: `daily_stock_limit` / `remaining_stock` / `low_stock_threshold`, atomic decrement in order transaction, auto sold-out at 0, staff low-stock warnings.
9. Offline resilience: local network staff operation, resilient print queue, idempotent late webhooks, PWA offline menu cache, documented offline guarantees.

### Phase 3: Multi-Tenant SaaS Architecture
1. Versioned SQL migration runner (`schema_migrations`) + seed for `"Manasvi Foods"` tenant.
2. `tenants` table + `tenant_id` across all business tables, repository/service tenant scoping, PostgreSQL Row-Level Security (RLS) policies, AES-256-GCM encrypted per-tenant payment keys, tenant settings (logo, brand colour, GST, opening hours, slot rules, printer config).
3. 4-tier RBAC (`SUPER_ADMIN`, `OWNER`, `MANAGER`, `STAFF`) + permission matrix in README.
4. Per-tenant `daily_token_counters` and `print_agents` (API key auth, heartbeat tracking, green/red live status on staff dashboard).
5. GST-ready bills (CGST/SGST breakup) + daily/weekly/monthly sales reports + CSV export.
6. Owner Analytics Dashboard (revenue today/week/month, hourly rush heatmap, top 10 items, average prep time, failed prints, cancelled/refunded orders).
7. Observability: structured JSON logging with `requestId`, `/healthz`, `/readyz`, `/metrics`.
8. Scripted PostgreSQL nightly backup & restore test (`scripts/`).

### Phase 4: Senior Product Designer Pass (UI, UX, Accessibility, Coupons, PWA)
1. Design system tokens (`tokens.css`: warm saffron/amber primary `#D97706`, deep forest green secondary `#15803D`, WCAG AA contrast, dark mode, per-tenant CSS variable theming) + typography pairing (`Plus Jakarta Sans`, `Inter`, `JetBrains Mono`).
2. Original SVG wordmark/logo for Manasvi Foods, favicon, PWA manifest, icons, service worker (`sw.js`).
3. Reusable UI component library (`Button`, `Card`, `Badge`, `Modal`, `Toast`, `Skeleton`, `EmptyState`, `Stepper`, `Table`).
4. Mobile-first student experience (44px+ tap targets, sticky cart bar, veg/non-veg indicators, illustrated food cards with lazy-load fallback, category chips, pickup slots, wait estimate, progress stepper, high-contrast white QR screen).
5. Counter-optimized Staff Kanban board (urgency timers amber/red, auto-focus scanner input, keyboard shortcuts, audio chime on new order, one-click actions, print agent heartbeat).
6. English + Hindi (`en`/`hi`) i18n toggle across all screens.
7. Accessibility (keyboard nav, aria labels, `focus-visible`, `prefers-reduced-motion`, dark mode).
8. Redesigned 58mm & 80mm thermal coupons with visually distinct **KITCHEN COPY** vs **STUDENT COPY**.
9. Route-level code splitting (`React.lazy` + `Suspense`) & bundle optimization.

### Phase 5: Quality, CI, Docs & E2E
1. ESLint + Prettier + strict TypeScript across all workspaces.
2. GitHub Actions CI workflow (`.github/workflows/ci.yml`) with PostgreSQL service container.
3. OpenAPI 3.0 specification + interactive `/api/docs` endpoint.
4. Playwright E2E tests (student order, staff status flow, `/display` board, cancel/refund, cash order).
5. New concurrency & isolation tests: slot-limit race, stock decrement race, refund idempotency, tenant A vs tenant B isolation.
6. Final build, full Postgres test run, Playwright run, and comprehensive `REPORT.md`.
