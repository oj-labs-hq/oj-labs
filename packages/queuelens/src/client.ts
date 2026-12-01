import type { AppStatus } from "./server/service.js";
import type { ActionResult, JobDetail, JobState, JobSummary, QueueInfo } from "./core/types.js";
import type { MetricPoint } from "./core/metrics.js";

export interface QueueLensClientOptions {
  /** Base URL of a running QueueLens server, e.g. http://localhost:9300 */
  url: string;
  token: string;
  fetch?: typeof fetch;
}

export class QueueLensApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "QueueLensApiError";
  }
}

/**
 * Typed client for the QueueLens HTTP API. Useful for scripts and CI gates, e.g. failing a
 * deploy when a queue has too many failed jobs.
 */
export class QueueLensClient {
  private readonly base: string;
  private readonly f: typeof fetch;
  constructor(private readonly options: QueueLensClientOptions) {
    this.base = options.url.replace(/\/+$/, "");
    this.f = options.fetch ?? fetch;
  }

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.f(`${this.base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.options.token}`,
        "x-queuelens": "1",
        ...(init.headers ?? {}),
      },
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (!res.ok && res.status !== 409)
      throw new QueueLensApiError(res.status, body.error ?? `HTTP ${res.status}`, body.code);
    return body as T;
  }

  overview() {
    return this.call<{ apps: AppStatus[]; metrics: MetricPoint[] }>("/api/overview");
  }
  queue(app: string, queue: string) {
    return this.call<QueueInfo>(
      `/api/queues/${encodeURIComponent(app)}/${encodeURIComponent(queue)}`,
    );
  }
  jobs(
    app: string,
    queue: string,
    state: JobState,
    options: { start?: number; limit?: number; search?: string } = {},
  ) {
    const q = new URLSearchParams({
      state,
      start: String(options.start ?? 0),
      limit: String(options.limit ?? 50),
      ...(options.search ? { search: options.search } : {}),
    });
    return this.call<JobSummary[]>(
      `/api/queues/${encodeURIComponent(app)}/${encodeURIComponent(queue)}/jobs?${q}`,
    );
  }
  job(app: string, queue: string, id: string) {
    return this.call<JobDetail>(
      `/api/jobs/${encodeURIComponent(app)}/${encodeURIComponent(queue)}/${encodeURIComponent(id)}`,
    );
  }
  retry(app: string, queue: string, id: string) {
    return this.call<ActionResult>(
      `/api/jobs/${encodeURIComponent(app)}/${encodeURIComponent(queue)}/${encodeURIComponent(id)}/retry`,
      { method: "POST" },
    );
  }
  metrics(options: { app?: string; queue?: string; rangeMinutes?: number } = {}) {
    const q = new URLSearchParams({
      range: String(options.rangeMinutes ?? 60),
      ...(options.app ? { app: options.app } : {}),
      ...(options.queue ? { queue: options.queue } : {}),
    });
    return this.call<MetricPoint[]>(`/api/metrics?${q}`);
  }
}
