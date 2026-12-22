import { PrintJobRecord, PrintQueueStore } from './db.js';

export class HttpPrintQueueStore implements PrintQueueStore {
  readonly dialect = 'http' as unknown as 'postgres' | 'sqlite';

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string
  ) {}

  private endpoint(path: string): string {
    return `${this.baseUrl.replace(/\/+$/, '')}/api/print-agent${path}`;
  }

  private async postJson<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.endpoint(path), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Print-Agent-Key': this.apiKey,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`PrintAgent API ${path} failed (${res.status}): ${text}`);
    }
    return (await res.json()) as T;
  }

  async recoverStuckJobs(): Promise<number> {
    // Handled server-side per tenant; HTTP agent never touches other tenants' stuck jobs.
    return 0;
  }

  async recordHeartbeat(_apiKey: string): Promise<string | null> {
    const res = await this.postJson<{ status: string; tenantId?: string }>('/heartbeat', {
      status: 'ONLINE',
    });
    return res.tenantId ?? null;
  }

  async claimNextJob(_tenantId?: string): Promise<PrintJobRecord | null> {
    const res = await this.postJson<{ job: PrintJobRecord | null }>('/jobs/claim');
    return res.job ?? null;
  }

  async markDone(jobId: string, _couponId: string): Promise<void> {
    await this.postJson(`/jobs/${encodeURIComponent(jobId)}/done`);
  }

  async markRetryOrFailed(
    job: PrintJobRecord,
    errorMessage: string,
    _baseBackoffMs: number
  ): Promise<'PENDING' | 'FAILED'> {
    const res = await this.postJson<{ status: 'PENDING' | 'FAILED' }>(
      `/jobs/${encodeURIComponent(job.id)}/fail`,
      { error: errorMessage.slice(0, 500) }
    );
    return res.status;
  }

  async close(): Promise<void> {
    // No persistent DB connection to close
  }
}
