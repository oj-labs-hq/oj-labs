import type { MetricPoint } from "./metrics.js";

export interface AlertRule {
  name: string;
  app?: string;
  /** Queue name, or omitted for every queue. */
  queue?: string;
  /**
   * failed_count: failed jobs within the window
   * failure_rate: failed / (completed + failed) within the window, 0–1
   * waiting: current waiting jobs (backlog)
   * no_workers: no workers connected while jobs are waiting
   * backend_down: the queue backend (Redis) is unreachable
   */
  metric: "failed_count" | "failure_rate" | "waiting" | "no_workers" | "backend_down";
  threshold: number;
  windowMinutes: number;
  /** Do not re-notify a firing alert more often than this. */
  cooldownMinutes: number;
}

export interface AlertState {
  rule: string;
  app: string;
  queue?: string;
  firing: boolean;
  value: number;
  since?: number;
  lastNotified?: number;
  message: string;
}

export interface AlertNotification {
  status: "firing" | "resolved";
  rule: string;
  app: string;
  queue?: string;
  value: number;
  threshold: number;
  message: string;
  at: string;
}

export type Notifier = (n: AlertNotification) => Promise<void>;

/** Posts alerts as JSON. The `text` field makes the payload Slack/Discord-webhook compatible. */
export function webhookNotifier(url: string, fetchImpl: typeof fetch = fetch): Notifier {
  return async (n) => {
    const icon = n.status === "firing" ? "🔴" : "✅";
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: `${icon} [QueueLens] ${n.message}`, ...n }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Alert webhook responded ${res.status}`);
  };
}

export interface EvaluationInput {
  app: string;
  queues: string[];
  points: MetricPoint[];
  workers: Record<string, number>;
  waiting: Record<string, number>;
  backendOk: boolean;
}

/** Evaluates rules after each poll; notifies on state transitions and respects cooldowns. */
export class AlertManager {
  private readonly states = new Map<string, AlertState>();

  constructor(
    private readonly rules: AlertRule[],
    private readonly notifiers: Notifier[],
    private readonly now: () => number = Date.now,
    private readonly onError: (err: unknown) => void = () => {},
  ) {}

  list(): AlertState[] {
    return [...this.states.values()];
  }

  async evaluate(input: EvaluationInput): Promise<AlertNotification[]> {
    const sent: AlertNotification[] = [];
    const now = this.now();
    for (const rule of this.rules) {
      if (rule.app && rule.app !== input.app) continue;
      const targets =
        rule.metric === "backend_down" ? [undefined] : rule.queue ? [rule.queue] : input.queues;
      for (const queue of targets) {
        const since = now - rule.windowMinutes * 60_000;
        const window = input.points.filter(
          (p) => p.ts >= since - 60_000 && (!queue || p.queue === queue),
        );
        let value = 0;
        let label = "";
        switch (rule.metric) {
          case "failed_count":
            value = window.reduce((s, p) => s + p.failed, 0);
            label = `${value} failed job(s) in ${rule.windowMinutes}m`;
            break;
          case "failure_rate": {
            const failed = window.reduce((s, p) => s + p.failed, 0);
            const total = failed + window.reduce((s, p) => s + p.completed, 0);
            value = total === 0 ? 0 : failed / total;
            label = `failure rate ${(value * 100).toFixed(1)}% over ${rule.windowMinutes}m`;
            break;
          }
          case "waiting":
            value = input.waiting[queue!] ?? 0;
            label = `${value} job(s) waiting`;
            break;
          case "no_workers":
            value = (input.workers[queue!] ?? 0) === 0 && (input.waiting[queue!] ?? 0) > 0 ? 1 : 0;
            label = value ? "jobs are waiting but no workers are connected" : "workers connected";
            break;
          case "backend_down":
            value = input.backendOk ? 0 : 1;
            label = value ? "queue backend is unreachable" : "queue backend reachable";
            break;
        }
        const firing =
          rule.metric === "no_workers" || rule.metric === "backend_down"
            ? value >= 1
            : value > rule.threshold;
        const key = `${rule.name}\u0000${input.app}\u0000${queue ?? ""}`;
        const prev = this.states.get(key);
        const message = `${rule.name}: ${input.app}${queue ? `/${queue}` : ""} ${label}`;
        const state: AlertState = {
          rule: rule.name,
          app: input.app,
          queue,
          firing,
          value,
          since: firing ? (prev?.firing ? prev.since : now) : undefined,
          lastNotified: prev?.lastNotified,
          message,
        };
        const transition = firing !== (prev?.firing ?? false);
        const cooledDown =
          !prev?.lastNotified || now - prev.lastNotified >= rule.cooldownMinutes * 60_000;
        // Notify on firing (respecting cooldown), on resolution of a notified alert, and periodically while firing.
        const shouldNotify = transition
          ? firing
            ? cooledDown
            : Boolean(prev?.lastNotified)
          : firing && cooledDown && Boolean(prev?.lastNotified);
        if (shouldNotify) {
          const n: AlertNotification = {
            status: firing ? "firing" : "resolved",
            rule: rule.name,
            app: input.app,
            queue,
            value,
            threshold: rule.threshold,
            message,
            at: new Date(now).toISOString(),
          };
          for (const notify of this.notifiers) {
            try {
              await notify(n);
            } catch (err) {
              this.onError(err);
            }
          }
          state.lastNotified = now;
          sent.push(n);
        }
        this.states.set(key, state);
      }
    }
    return sent;
  }
}
