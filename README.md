# Manasvi Foods — Canteen Ordering, Token & Thermal Coupon SaaS

**Manasvi Foods** is a production-grade, multi-tenant canteen ordering, atomic token generation, and dual thermal coupon printing SaaS platform. Students order and pay via UPI/Razorpay (or cash at the counter), track live prep status and pickup slots, view the counter TV board (`/display`), and collect food with verified QR coupons — while an offline-resilient ESC/POS print agent automatically prints visually distinct **KITCHEN COPY** and **STUDENT COPY** thermal tickets.

---

## Architecture

- **`/backend-java`**: Java (Spring Boot 3.4.5, Maven Wrapper) REST & SSE API.
  - PostgreSQL (`JdbcTemplate` + `TransactionTemplate`) primary database with Row-Level Security (`db/postgres-schema.sql`, `db/postgres-rls.sql`) + automatic SQLite WAL fallback (`db/sqlite-schema.sql`) for local zero-Docker dev.
  - Pluggable adapters: `PaymentAdapter` (`MOCK` in dev/test, `RAZORPAY` with HMAC webhook + refund support in production), `OtpAdapter`, and `NotificationAdapter`.
  - Observability: `/healthz`, `/readyz`, `/metrics` (Prometheus & JSON), and OpenAPI 3.0 docs at `/api/docs`.
- **`/print-agent`**: Dedicated background worker polling `print_jobs` (`FOR UPDATE SKIP LOCKED` on Postgres) with exponential backoff retries, heartbeat reporting, and `MockPrinterDriver` (ASCII + HTML + PDF) or `NetworkEscPosDriver` (TCP port 9100 for 58mm/80mm thermal printers).
- **`/frontend`**: Installable React 19 + Vite PWA with warm editorial design system, dark mode, English + Hindi (`en`/`hi`) i18n, `/display` TV token board, Staff Kanban counter UI, and Owner Analytics & GST Reports console.

---

## Role-Based Access Control (RBAC) Matrix

| Capability | `STAFF` | `MANAGER` | `OWNER` | `SUPER_ADMIN` |
| --- | :---: | :---: | :---: | :---: |
| Live Queue, Status Updates, QR/Token Verify & Collect | ✅ | ✅ | ✅ | ✅ |
| Walk-in Cash Order & Coupon Reprint / Print Retry | ✅ | ✅ | ✅ | ✅ |
| Cancel & Refund Active Orders at Counter | ✅ | ✅ | ✅ | ✅ |
| Daily Summary & Print Agent Heartbeat Status | ✅ | ✅ | ✅ | ✅ |
| Menu CRUD, Daily Stock Limits & Stock Reset | ❌ | ✅ | ✅ | ✅ |
| Pickup Slot Creation | ❌ | ✅ | ✅ | ✅ |
| GST Sales Reports, CSV Export, Owner Analytics & Audit Logs | ❌ | ✅ | ✅ | ✅ |
| Tenant Brand Settings, GSTIN & Encrypted Payment Keys | ❌ | ❌ | ✅ | ✅ |
| Create / Manage Print Agent API Keys | ❌ | ❌ | ✅ | ✅ |
| Provision & Manage Multi-Tenant Canteens (`/api/platform/*`) | ❌ | ❌ | ❌ | ✅ |

---

## Default Accounts (CHANGE IN PRODUCTION!)

Running `npm run seed` creates accounts under the default tenant (`slug: manasvi-foods`):

| Role | Username | Default Password (`.env.example`) |
| --- | --- | --- |
| `SUPER_ADMIN` | `superadmin` | `canteen-admin-123` |
| `OWNER` | `admin` | `canteen-admin-123` |
| `MANAGER` | `manager` | `canteen-admin-123` |
| `STAFF` | `staff` | `canteen-staff-123` |

> **Production Safety Gate:** When `NODE_ENV=production`, the server **refuses to start** if `PAYMENT_PROVIDER=mock`, `JWT_SECRET` or `QR_HMAC_SECRET` are default/weak, `STAFF_DEFAULT_PASSWORD` or `ADMIN_DEFAULT_PASSWORD` are unchanged defaults, or `CORS_ORIGIN` contains `*`.

---

## Quick Start

### Option A: Docker Compose (PostgreSQL 16 + Full Stack)

```bash
cp .env.example .env
# Update secrets & PAYMENT_PROVIDER=razorpay before production use
docker compose up --build
```

- **App (Student / Display / Staff / Owner):** http://localhost:5173
- **TV Token Board:** http://localhost:5173/display
- **API Docs (OpenAPI / Swagger):** http://localhost:4000/api/docs
- **Health / Readiness / Metrics:** `/healthz`, `/readyz`, `/metrics`

### Option B: Local Run (PostgreSQL or Zero-Docker SQLite WAL)

```bash
cp .env.example .env
npm install

# Build Spring Boot backend JAR (auto-migrates & seeds on startup)
cd backend-java
./mvnw -DskipTests package   # Windows: .\mvnw.cmd -DskipTests package
cd ..
```

Run the 3 services in separate terminals:
```bash
npm run dev:backend      # Starts backend-java/target/canteen-backend-2.0.0.jar on :4000
npm run dev:print-agent  # Starts print-agent worker
npm run dev:frontend     # Starts Vite frontend on :5173
```

---

## Testing & Quality

```bash
npm run lint                                    # ESLint across print-agent & frontend
npm run build                                   # TypeScript + Vite production build
cd backend-java && ./mvnw test                  # JUnit integration, 300+60 concurrency & security tests
npm run test:e2e                                # Playwright Chromium E2E against Spring Boot JAR
```

To run the Java backend tests against PostgreSQL instead of SQLite:
```bash
DB_CLIENT=postgres DATABASE_URL=postgresql://canteen:canteen_secret@localhost:5432/canteen_db ./mvnw test
```

---

## Offline & Failure Resilience Matrix

| Scenario | What Works | What Does Not / Behaviour |
| --- | --- | --- |
| **Thermal printer powered off / out of paper** | Paid orders still succeed and create 2 `print_jobs` atomically; `print-agent` retries with exponential backoff and recovers automatically when printer returns. Staff see failed jobs & can click **Retry Now**. | Physical paper won't feed until printer is back online; students still have their digital QR in **My Token**. |
| **External internet drops (Local Counter LAN deployment)** | Staff Counter Kanban, Walk-in Cash Orders, QR/Token Verification & Collection, `/display` TV Board, and LAN ESC/POS printing continue working normally over canteen Wi-Fi. PWA caches menu offline. | Live UPI/Razorpay checkout and outbound SMS require internet; Razorpay webhooks queued by Razorpay are processed idempotently once internet returns. |
| **Student network drops after UPI payment** | Razorpay server-to-server webhook confirms payment, assigns daily token, and prints coupons. Student sees live status on reconnect. | Client redirect handler does not run until student reconnects (covered by webhook). |
| **Cloud VPS deployment + counter printer** | Run backend/Postgres/frontend on Cloud VPS behind HTTPS; run `print-agent` on counter PC via SSH tunnel/WireGuard or `/api/print-agent/*` with `X-Print-Agent-Key`. | Requires counter internet for remote VPS polling; Cash Orders work when counter has internet. |

---

## Nightly PostgreSQL Backups & Restore Verification

Automated scripts are included in `/scripts`:

- **Linux/macOS Cron (e.g. 02:00 AM daily):**
  ```bash
  0 2 * * * cd /opt/manasvi-foods && ./scripts/backup-postgres.sh >> /var/log/manasvi-backup.log 2>&1
  ```
- **Windows PowerShell:**
  ```powershell
  .\scripts\backup-postgres.ps1
  .\scripts\verify-restore.ps1
  ```
`verify-restore` creates a temporary database, restores the latest dump, asserts table counts, and cleans up the temporary database.

## Pilot checklist (Single Windows PC in a Canteen)

Follow these exact steps to run **Manasvi Foods** on a single Windows counter PC serving students over Wi-Fi / internet and printing to a local LAN thermal printer:

### 1. Prerequisites & Environment (`.env`)
1. Install **Docker Desktop** (WSL2 backend enabled), **Node.js 22 LTS**, and **cloudflared**.
2. Copy `.env.example` to `.env` in the repo root and set real production values (never commit `.env`):
   ```powershell
   Copy-Item .env.example .env
   ```
3. In `.env`, configure:
   - `NODE_ENV=production`
   - `DB_CLIENT=postgres`
   - `DATABASE_URL=postgresql://canteen:<STRONG_PG_PASSWORD>@localhost:5432/canteen_db`
   - `JWT_SECRET`, `QR_HMAC_SECRET`, `TENANT_KEYS_ENCRYPTION_KEY`: 32+ random hex chars each
   - `STAFF_DEFAULT_PASSWORD`, `ADMIN_DEFAULT_PASSWORD`: unique strong passwords (the server refuses to boot in `production` if defaults or mock adapters are active)
   - `PAYMENT_PROVIDER=razorpay` plus `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
   - `OTP_PROVIDER=webhook` + `OTP_WEBHOOK_URL` (or `msg91` / `twilio` credentials)
   - `NOTIFICATION_PROVIDER=webhook` + `NOTIFICATION_WEBHOOK_URL`
   - `CORS_ORIGIN=https://canteen.yourdomain.com,http://localhost:8080`
   - `CANTEEN_TIMEZONE=Asia/Kolkata`

### 2. Start PostgreSQL
```powershell
docker compose up -d postgres
npm install
npm run build
cd backend-java
.\mvnw.cmd -DskipTests package
cd ..
```
Verify Postgres health: `docker ps` shows `manasvi-foods-postgres` healthy on `127.0.0.1:5432`. The Spring Boot backend applies schemas (`db/postgres-schema.sql`, `db/postgres-rls.sql`) and seeds default records automatically on startup.

### 3. Printer Static IP & Print Agent
1. Open your canteen Wi-Fi/LAN router admin and bind a **DHCP reservation** for the thermal printer MAC address (e.g. `192.168.1.250`).
2. Confirm TCP port `9100` is reachable from the counter PC:
   ```powershell
   Test-NetConnection -ComputerName 192.168.1.250 -Port 9100
   ```
3. In `.env` set:
   - `PRINTER_DRIVER=network`
   - `PRINTER_HOST=192.168.1.250`
   - `PRINTER_PORT=9100`
   - `PRINTER_PAPER_WIDTH=80` (or `58` for 58mm rolls)
   - `PRINT_AGENT_KEY` matching the API key generated for your counter print agent (or seeded dev key rotated via **Admin -> Tenants/Print Agents**).

### 4. Start Backend, Print Agent & Frontend Production Build
Build the production assets (`frontend/dist`, `backend/dist`, `print-agent/dist`):
```powershell
npm run build
```
Run either via Docker Compose (full stack on port `8080`):
```powershell
docker compose up -d --build
```
Or run directly on the host with a process manager serving `frontend/dist` + proxying `/api` to `http://127.0.0.1:4000`:
```powershell
# Backend API (Spring Boot JAR on port 4000)
java -jar backend-java/target/canteen-backend-2.0.0.jar

# Print Agent (polls print queue & keeps running even if internet drops)
node print-agent/dist/worker.js

# Frontend static bundle via Nginx container (port 8080 -> /api proxied to backend:4000) or reverse proxy
```
Check readiness: open `http://localhost:4000/readyz` and verify `{"status":"ready"}`.

### 5. Public HTTPS via Cloudflare Tunnel
Do not port-forward your canteen router. Expose the frontend+API reverse proxy (port `8080`) over HTTPS with Cloudflare Tunnel:
```powershell
cloudflared tunnel login
cloudflared tunnel create manasvi-foods
cloudflared tunnel route dns manasvi-foods canteen.yourdomain.com
cloudflared tunnel run --url http://localhost:8080 manasvi-foods
```
(Install as a Windows service with `cloudflared service install` so it starts automatically on boot.)

### 6. Razorpay Test Webhook
1. Open **Razorpay Dashboard -> Developers -> Webhooks -> + Add New Webhook**.
2. Set Webhook URL to `https://canteen.yourdomain.com/api/payments/webhook`.
3. Set Secret to the exact `RAZORPAY_WEBHOOK_SECRET` from `.env`.
4. Subscribe to events: `payment.captured` and `payment.failed`.
5. Use Razorpay **Test Mode** first: place a ₹20 order on `https://canteen.yourdomain.com`, complete test UPI payment, verify webhook delivery `200 OK`, token allocation, and both **KITCHEN COPY** and **STUDENT COPY** printing.

### 7. Nightly Backup via Windows Task Scheduler
Schedule `scripts/backup-postgres.ps1` at `23:30` daily (keep backups directory outside git / synced to OneDrive or external USB):
```powershell
schtasks /Create /TN "ManasviFoodsNightlyBackup" `
  /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"E:\D drive data\projects\canteen\scripts\backup-postgres.ps1\" -BackupDir \"E:\D drive data\projects\canteen\backups\"" `
  /SC DAILY /ST 23:30 /RL HIGHEST /F
```
Test backup & restore immediately:
```powershell
.\scripts\backup-postgres.ps1
.\scripts\verify-restore.ps1
```

### 8. What to Do If the Canteen PC Restarts
1. Confirm **Docker Desktop** starts automatically on Windows sign-in (`manasvi-foods-postgres` and compose containers have `restart: unless-stopped`).
2. Confirm `cloudflared` Windows service (or PM2 startup) is running (`Get-Service cloudflared`).
3. Open `http://localhost:8080/staff` -> sign in -> check the top **Print Agent Heartbeat** badge is **GREEN (Online)**.
4. Check `http://localhost:8080/display` on the overhead counter TV -> click fullscreen if needed; SSE auto-reconnects if offline briefly.
5. Check any stuck orders under **Staff -> Print Jobs** (unprinted jobs automatically drain from `print_jobs` as soon as the agent comes up).

