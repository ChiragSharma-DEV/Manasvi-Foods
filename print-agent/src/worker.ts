import { pathToFileURL } from 'node:url';
import { printEnv } from './config.js';
import { PrintQueueStore } from './db.js';
import { MockPrinterDriver } from './drivers/mockDriver.js';
import { NetworkEscPosDriver } from './drivers/networkDriver.js';
import { PrinterDriver } from './drivers/printerDriver.js';
import { CouponPrintPayload } from './escpos.js';
import { HttpPrintQueueStore } from './httpStore.js';

export class PrintWorker {
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private resolvedTenantId: string | undefined;

  constructor(
    private readonly store: PrintQueueStore,
    private readonly driver: PrinterDriver,
    private readonly options: {
      pollIntervalMs?: number;
      baseBackoffMs?: number;
      quiet?: boolean;
      tenantId?: string;
      apiKey?: string;
    } = {}
  ) {
    this.resolvedTenantId = options.tenantId || undefined;
  }

  async processOneJob(): Promise<boolean> {
    const job = await this.store.claimNextJob(this.resolvedTenantId);
    if (!job) return false;

    try {
      const payload = JSON.parse(job.payload_json) as CouponPrintPayload;
      await this.driver.printCoupon(job.id, payload);
      await this.store.markDone(job.id, job.coupon_id);
      if (!this.options.quiet) {
        console.log(
          `[PrintWorker] DONE job=${job.id} token=#${payload.tokenNo} (${payload.couponType})`
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const nextStatus = await this.store.markRetryOrFailed(
        job,
        message,
        this.options.baseBackoffMs ?? printEnv.PRINT_BASE_BACKOFF_MS
      );
      if (!this.options.quiet) {
        console.error(
          `[PrintWorker] Print error job=${job.id} -> ${nextStatus} (attempt ${job.attempts + 1}/${job.max_attempts}): ${message}`
        );
      }
    }
    return true;
  }

  async drainAvailable(maxJobs = 500): Promise<number> {
    let processed = 0;
    while (processed < maxJobs) {
      const didWork = await this.processOneJob();
      if (!didWork) break;
      processed++;
    }
    return processed;
  }

  async start(): Promise<void> {
    this.running = true;
    const recovered = await this.store.recoverStuckJobs();
    if (recovered > 0 && !this.options.quiet) {
      console.log(`[PrintWorker] Recovered ${recovered} stuck PRINTING job(s) back to PENDING.`);
    }

    const tick = async () => {
      if (!this.running) return;
      try {
        const key = this.options.apiKey ?? printEnv.PRINT_AGENT_KEY;
        if (this.store.recordHeartbeat) {
          const tid = key ? await this.store.recordHeartbeat(key).catch(() => null) : null;
          if (!tid) {
            this.resolvedTenantId = undefined;
            if (!this.options.quiet) {
              console.warn('[PrintWorker] Heartbeat unauthorized or failed; skipping job poll.');
            }
          } else {
            this.resolvedTenantId = tid;
            await this.drainAvailable(20);
          }
        } else {
          await this.drainAvailable(20);
        }
      } catch (err) {
        if (!this.options.quiet) {
          console.error('[PrintWorker] Poll error:', err);
        }
      }
      if (this.running) {
        this.timer = setTimeout(tick, this.options.pollIntervalMs ?? printEnv.PRINT_POLL_INTERVAL_MS);
      }
    };

    void tick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

export function createConfiguredDriver(): PrinterDriver {
  const paperWidth = printEnv.PRINTER_PAPER_WIDTH as 58 | 80;
  if (printEnv.PRINTER_DRIVER === 'network') {
    return new NetworkEscPosDriver({
      host: printEnv.PRINTER_HOST,
      port: printEnv.PRINTER_PORT,
      paperWidth,
    });
  }
  return new MockPrinterDriver({
    outputDir: printEnv.PRINT_OUTPUT_DIR,
    paperWidth,
  });
}

async function runCli(): Promise<void> {
  if (!printEnv.PRINT_AGENT_KEY) {
    throw new Error('PRINT_AGENT_KEY is required');
  }
  const store = new HttpPrintQueueStore(printEnv.BACKEND_URL, printEnv.PRINT_AGENT_KEY);
  const driver = createConfiguredDriver();
  const worker = new PrintWorker(store, driver, { apiKey: printEnv.PRINT_AGENT_KEY });

  console.log(
    `[PrintAgent] Started | Mode=HTTP (${printEnv.BACKEND_URL}) | Driver=${driver.driverName} | Output=${printEnv.PRINT_OUTPUT_DIR}`
  );
  await worker.start();

  const shutdown = async () => {
    console.log('[PrintAgent] Shutting down...');
    await worker.stop();
    await store.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error('[PrintAgent] Fatal error:', err);
    process.exit(1);
  });
}
