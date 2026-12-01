import type { JobState, QueueAdapter, QueueCounts, QueueEvent } from "./types.js";

/** One minute of activity for one queue. */
export interface MetricPoint {
  /** Start of the minute (ms since epoch). */
  ts: number;
  app: string;
  queue: string;
  completed: number;
  failed: number;
  waiting: number;
  active: number;
  delayed: number;
  /** Processing duration percentiles for jobs finished in this minute (ms). */
  p50?: number;
  p95?: number;
  avg?: number;
}

/** Persistence for metric points. Memory is the default; Postgres keeps history across restarts. */
export interface MetricsStore {
  upsert(points: MetricPoint[]): Promise<void>;
  query(filter: { app?: string; queue?: string; since: number }): Promise<MetricPoint[]>;
  prune(before: number): Promise<number>;
  close?(): Promise<void>;
}

export class MemoryMetricsStore implements MetricsStore {
  private readonly points = new Map<string, MetricPoint>();
  async upsert(points: MetricPoint[]) {
    for (const p of points) this.points.set(`${p.app}\u0000${p.queue}\u0000${p.ts}`, { ...p });
  }
  async query(f: { app?: string; queue?: string; since: number }) {
    return [...this.points.values()]
      .filter(
        (p) => p.ts >= f.since && (!f.app || p.app === f.app) && (!f.queue || p.queue === f.queue),
      )
      .sort((a, b) => a.ts - b.ts);
  }
  async prune(before: number) {
    let n = 0;
    for (const [k, p] of this.points)
      if (p.ts < before) {
        this.points.delete(k);
        n++;
      }
    return n;
  }
}

type Row = Record<string, unknown>;
export interface SqlClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }>;
  end?(): Promise<void>;
  close?(): Promise<void>;
}

/** PostgreSQL-backed history. Works with `pg` Pool/Client and PGlite. */
export class PostgresMetricsStore implements MetricsStore {
  constructor(
    private readonly db: SqlClient,
    private readonly table = "queuelens_metrics",
  ) {
    if (!/^[a-z_][a-z0-9_]{0,40}$/.test(table)) throw new Error(`Invalid table name ${table}`);
  }

  async migrate() {
    await this.db.query(`CREATE TABLE IF NOT EXISTS ${this.table} (
      ts TIMESTAMPTZ NOT NULL, app TEXT NOT NULL, queue TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
      waiting INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 0, delayed INTEGER NOT NULL DEFAULT 0,
      p50 DOUBLE PRECISION, p95 DOUBLE PRECISION, avg DOUBLE PRECISION,
      PRIMARY KEY (app, queue, ts))`);
  }

  async upsert(points: MetricPoint[]) {
    for (const p of points) {
      await this.db.query(
        `INSERT INTO ${this.table} (ts, app, queue, completed, failed, waiting, active, delayed, p50, p95, avg)
         VALUES (to_timestamp($1 / 1000.0), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (app, queue, ts) DO UPDATE SET completed = EXCLUDED.completed, failed = EXCLUDED.failed,
           waiting = EXCLUDED.waiting, active = EXCLUDED.active, delayed = EXCLUDED.delayed,
           p50 = EXCLUDED.p50, p95 = EXCLUDED.p95, avg = EXCLUDED.avg`,
        [
          p.ts,
          p.app,
          p.queue,
          p.completed,
          p.failed,
          p.waiting,
          p.active,
          p.delayed,
          p.p50 ?? null,
          p.p95 ?? null,
          p.avg ?? null,
        ],
      );
    }
  }

  async query(f: { app?: string; queue?: string; since: number }) {
    const { rows } = await this.db.query(
      `SELECT (EXTRACT(EPOCH FROM ts) * 1000)::bigint AS ts, app, queue, completed, failed, waiting, active, delayed, p50, p95, avg
         FROM ${this.table}
        WHERE ts >= to_timestamp($1 / 1000.0) AND ($2::text IS NULL OR app = $2) AND ($3::text IS NULL OR queue = $3)
        ORDER BY ts`,
      [f.since, f.app ?? null, f.queue ?? null],
    );
    const num = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
    return rows.map((r) => ({
      ts: Number(r.ts),
      app: String(r.app),
      queue: String(r.queue),
      completed: Number(r.completed),
      failed: Number(r.failed),
      waiting: Number(r.waiting),
      active: Number(r.active),
      delayed: Number(r.delayed),
      p50: num(r.p50),
      p95: num(r.p95),
      avg: num(r.avg),
    }));
  }

  async prune(before: number) {
    const { rows } = await this.db.query(
      `WITH d AS (DELETE FROM ${this.table} WHERE ts < to_timestamp($1 / 1000.0) RETURNING 1) SELECT count(*)::int AS n FROM d`,
      [before],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async close() {
    await (this.db.end?.() ?? this.db.close?.());
  }
}

export function percentile(sorted: number[], p: number): number | undefined {
  if (sorted.length === 0) return undefined;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export interface JobHistoryEntry {
  type: QueueEvent["type"];
  at: number;
  failedReason?: string;
}

/**
 * Builds per-minute metrics. Throughput and durations come from recently finished jobs read
 * on each poll (deduplicated by id+finish time), which works identically for every adapter
 * and survives missed events. Live events feed a bounded per-job execution history.
 */
export class MetricsCollector {
  private readonly seen = new Map<string, number>(); // key → finishedAt, bounded
  private readonly buckets = new Map<
    string,
    { completed: number; failed: number; durations: number[] }
  >();
  private readonly history = new Map<string, JobHistoryEntry[]>();
  readonly latestCounts = new Map<string, QueueCounts>();

  constructor(
    private readonly app: string,
    private readonly adapter: QueueAdapter,
    private readonly store: MetricsStore,
    private readonly now: () => number = Date.now,
    private readonly sampleSize = 200,
  ) {}

  /** Records a live event into the bounded execution history. */
  recordEvent(e: QueueEvent) {
    if (!e.jobId) return;
    const key = `${e.queue}\u0000${e.jobId}`;
    const list = this.history.get(key) ?? [];
    list.push({ type: e.type, at: e.at, failedReason: e.failedReason });
    if (list.length > 50) list.shift();
    this.history.delete(key);
    this.history.set(key, list);
    if (this.history.size > 10_000) this.history.delete(this.history.keys().next().value!);
  }

  jobHistory(queue: string, id: string): JobHistoryEntry[] {
    return [...(this.history.get(`${queue}\u0000${id}`) ?? [])];
  }

  async poll(queues: string[]): Promise<MetricPoint[]> {
    const points: MetricPoint[] = [];
    const minute = Math.floor(this.now() / 60_000) * 60_000;
    for (const queue of queues) {
      const info = await this.adapter.getQueue(queue);
      this.latestCounts.set(queue, info.counts);
      for (const state of ["completed", "failed"] as JobState[]) {
        const jobs = await this.adapter.listJobs(queue, state, 0, this.sampleSize - 1);
        for (const j of jobs) {
          if (!j.finishedAt) continue;
          const key = `${queue}\u0000${j.id}\u0000${j.finishedAt}`;
          if (this.seen.has(key)) continue;
          this.seen.set(key, j.finishedAt);
          const bucketTs = Math.floor(j.finishedAt / 60_000) * 60_000;
          const bkey = `${queue}\u0000${bucketTs}`;
          const b = this.buckets.get(bkey) ?? { completed: 0, failed: 0, durations: [] };
          if (state === "completed") b.completed++;
          else b.failed++;
          if (j.durationMs !== undefined && b.durations.length < 5000)
            b.durations.push(j.durationMs);
          this.buckets.set(bkey, b);
        }
      }
      while (this.seen.size > 50_000) this.seen.delete(this.seen.keys().next().value!);
      // Emit the current minute and any minute that received late completions.
      for (const [bkey, b] of this.buckets) {
        const [q, tsStr] = bkey.split("\u0000") as [string, string];
        if (q !== queue) continue;
        const ts = Number(tsStr);
        const sorted = [...b.durations].sort((x, y) => x - y);
        const isCurrent = ts === minute;
        points.push({
          ts,
          app: this.app,
          queue,
          completed: b.completed,
          failed: b.failed,
          waiting: isCurrent ? info.counts.waiting : 0,
          active: isCurrent ? info.counts.active : 0,
          delayed: isCurrent ? info.counts.delayed : 0,
          p50: percentile(sorted, 50),
          p95: percentile(sorted, 95),
          avg: sorted.length ? sorted.reduce((s, x) => s + x, 0) / sorted.length : undefined,
        });
        if (ts < minute - 3_600_000) this.buckets.delete(bkey);
      }
      if (!points.some((p) => p.queue === queue && p.ts === minute)) {
        points.push({
          ts: minute,
          app: this.app,
          queue,
          completed: 0,
          failed: 0,
          waiting: info.counts.waiting,
          active: info.counts.active,
          delayed: info.counts.delayed,
        });
      }
    }
    await this.store.upsert(points);
    return points;
  }
}
