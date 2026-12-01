import { EventEmitter } from "node:events";
import { OJError, errorMessage } from "@oj-labs/shared";
import { AlertManager, webhookNotifier, type AlertRule, type Notifier } from "../core/alerts.js";
import {
  MetricsCollector,
  MemoryMetricsStore,
  type MetricPoint,
  type MetricsStore,
} from "../core/metrics.js";
import {
  JOB_STATES,
  type ActionResult,
  type JobState,
  type QueueAdapter,
  type QueueEvent,
  type QueueInfo,
  type WorkerInfo,
} from "../core/types.js";

export interface AppRuntime {
  name: string;
  adapter: QueueAdapter;
  /** Optional explicit queue list; otherwise discovered from the adapter. */
  queues?: string[];
}

export interface AppStatus {
  name: string;
  kind: string;
  connected: boolean;
  latencyMs?: number;
  error?: string;
  lastPollAt?: number;
  queues: QueueInfo[];
}

export interface ServiceOptions {
  apps: AppRuntime[];
  metrics?: MetricsStore;
  pollIntervalMs?: number;
  metricsRetentionHours?: number;
  alertRules?: AlertRule[];
  alertWebhookUrl?: string;
  notifiers?: Notifier[];
  now?: () => number;
  fetch?: typeof fetch;
}

/**
 * Orchestrates adapters, metric collection and alerts. Each app is polled independently so
 * one unreachable Redis does not affect the others, and failures are surfaced as status
 * instead of crashing the server.
 */
export class QueueLensService {
  readonly events = new EventEmitter();
  readonly metrics: MetricsStore;
  private readonly apps = new Map<
    string,
    {
      runtime: AppRuntime;
      collector: MetricsCollector;
      status: AppStatus;
      unsubscribe?: () => Promise<void>;
    }
  >();
  private readonly alerts: AlertManager;
  private timer?: NodeJS.Timeout;
  private readonly now: () => number;

  constructor(private readonly options: ServiceOptions) {
    this.now = options.now ?? Date.now;
    this.metrics = options.metrics ?? new MemoryMetricsStore();
    const notifiers = [...(options.notifiers ?? [])];
    if (options.alertWebhookUrl)
      notifiers.push(webhookNotifier(options.alertWebhookUrl, options.fetch));
    this.alerts = new AlertManager(options.alertRules ?? [], notifiers, this.now, (err) =>
      this.events.emit("alert-error", err),
    );
    for (const runtime of options.apps) {
      this.apps.set(runtime.name, {
        runtime,
        collector: new MetricsCollector(runtime.name, runtime.adapter, this.metrics, this.now),
        status: { name: runtime.name, kind: runtime.adapter.kind, connected: false, queues: [] },
      });
    }
  }

  appNames(): string[] {
    return [...this.apps.keys()];
  }

  private app(name: string) {
    const a = this.apps.get(name);
    if (!a) throw new OJError("QL_APP_NOT_FOUND", `Unknown app "${name}".`);
    return a;
  }

  adapter(app: string): QueueAdapter {
    return this.app(app).runtime.adapter;
  }

  async start(): Promise<void> {
    await this.pollAll();
    for (const [name, a] of this.apps) {
      try {
        const queues = a.runtime.queues ?? (await a.runtime.adapter.listQueues());
        a.unsubscribe = await a.runtime.adapter.subscribe(queues, (e: QueueEvent) => {
          a.collector.recordEvent(e);
          this.events.emit("queue-event", { app: name, ...e });
        });
      } catch (err) {
        a.status.error = errorMessage(err);
      }
    }
    const interval = this.options.pollIntervalMs ?? 5000;
    const loop = () => {
      this.timer = setTimeout(async () => {
        await this.pollAll();
        loop();
      }, interval);
      this.timer.unref?.();
    };
    loop();
  }

  /** Polls every app once. Never throws; per-app errors become status. */
  async pollAll(): Promise<void> {
    await Promise.all([...this.apps.keys()].map((name) => this.poll(name)));
    const retention = (this.options.metricsRetentionHours ?? 168) * 3_600_000;
    await this.metrics.prune(this.now() - retention).catch(() => 0);
    this.events.emit("polled");
  }

  async poll(name: string): Promise<AppStatus> {
    const a = this.app(name);
    const health = await a.runtime.adapter.health();
    let points: MetricPoint[] = [];
    const workers: Record<string, number> = {};
    const waiting: Record<string, number> = {};
    if (health.ok) {
      try {
        const queues = a.runtime.queues ?? (await a.runtime.adapter.listQueues());
        points = await a.collector.poll(queues);
        a.status.queues = await Promise.all(queues.map((q) => a.runtime.adapter.getQueue(q)));
        for (const q of a.status.queues) {
          workers[q.name] = q.workers;
          waiting[q.name] = q.counts.waiting;
        }
        a.status.connected = true;
        a.status.error = undefined;
      } catch (err) {
        a.status.connected = false;
        a.status.error = errorMessage(err);
      }
    } else {
      a.status.connected = false;
      a.status.error = health.error ?? "unreachable";
    }
    a.status.latencyMs = health.latencyMs;
    a.status.lastPollAt = this.now();
    const recent = await this.metrics
      .query({ app: name, since: this.now() - 3_600_000 })
      .catch(() => points);
    const fired = await this.alerts.evaluate({
      app: name,
      queues: a.status.queues.map((q) => q.name),
      points: recent,
      workers,
      waiting,
      backendOk: a.status.connected,
    });
    for (const n of fired) this.events.emit("alert", n);
    return a.status;
  }

  status(): AppStatus[] {
    return [...this.apps.values()].map((a) => ({ ...a.status, queues: [...a.status.queues] }));
  }

  alertStates() {
    return this.alerts.list();
  }

  /** Live counts for one queue (falls back to an error if the backend is down). */
  async queue(app: string, queue: string): Promise<QueueInfo> {
    return this.adapter(app).getQueue(queue);
  }

  async jobs(app: string, queue: string, state: JobState, start = 0, limit = 50, search?: string) {
    if (!JOB_STATES.includes(state))
      throw new OJError("QL_BAD_REQUEST", `Unknown state "${state}".`);
    const size = Math.min(Math.max(limit, 1), 200);
    if (!search) return this.adapter(app).listJobs(queue, state, start, start + size - 1);
    // Search is bounded: scan at most 1,000 jobs of this state for a name or id match.
    const needle = search.toLowerCase();
    const scanned = await this.adapter(app).listJobs(queue, state, 0, 999);
    return scanned
      .filter(
        (j) =>
          j.id.toLowerCase().includes(needle) ||
          j.name.toLowerCase().includes(needle) ||
          j.failedReason?.toLowerCase().includes(needle),
      )
      .slice(start, start + size);
  }

  async job(app: string, queue: string, id: string) {
    const detail = await this.adapter(app).getJob(queue, id);
    if (!detail) return undefined;
    return { ...detail, history: this.app(app).collector.jobHistory(queue, id) };
  }

  async workers(app: string): Promise<WorkerInfo[]> {
    const a = this.app(app);
    const queues = a.status.queues.map((q) => q.name);
    const lists = await Promise.all(queues.map((q) => a.runtime.adapter.listWorkers(q)));
    return lists.flat();
  }

  async action(
    app: string,
    queue: string,
    action: "retry" | "remove" | "promote",
    id: string,
  ): Promise<ActionResult> {
    const adapter = this.adapter(app);
    const capability = action === "retry" ? "retry" : action === "remove" ? "remove" : "promote";
    if (!adapter.capabilities[capability])
      throw new OJError("QL_UNSUPPORTED", `${adapter.kind} does not support ${action}.`);
    const result =
      action === "retry"
        ? await adapter.retryJob(queue, id)
        : action === "remove"
          ? await adapter.removeJob(queue, id)
          : await adapter.promoteJob(queue, id);
    this.events.emit("action", { app, queue, id, action, result });
    return result;
  }

  async queueAction(
    app: string,
    queue: string,
    action: "pause" | "resume" | "retry-failed",
    limit = 100,
  ): Promise<ActionResult & { retried?: number; failedToRetry?: number }> {
    const adapter = this.adapter(app);
    if (action === "pause") return adapter.pauseQueue(queue);
    if (action === "resume") return adapter.resumeQueue(queue);
    const failed = await adapter.listJobs(queue, "failed", 0, Math.min(limit, 1000) - 1);
    let retried = 0;
    let failedToRetry = 0;
    for (const j of failed) {
      const r = await adapter.retryJob(queue, j.id);
      if (r.ok) retried++;
      else failedToRetry++;
    }
    return {
      ok: failedToRetry === 0,
      retried,
      failedToRetry,
      message: `Re-queued ${retried} of ${failed.length} failed job(s).`,
    };
  }

  async metricsFor(app: string | undefined, queue: string | undefined, rangeMinutes: number) {
    return this.metrics.query({ app, queue, since: this.now() - rangeMinutes * 60_000 });
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    for (const a of this.apps.values()) await a.unsubscribe?.().catch(() => {});
  }

  async close(): Promise<void> {
    await this.stop();
    for (const a of this.apps.values()) await a.runtime.adapter.close().catch(() => {});
    await this.metrics.close?.().catch(() => {});
  }
}
