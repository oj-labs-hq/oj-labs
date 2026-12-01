import { OJError, redactUrlCredentials } from "@oj-labs/shared";
import { applyVisibility } from "../core/payload.js";
import {
  JOB_STATES,
  type ActionResult,
  type JobDetail,
  type JobState,
  type JobSummary,
  type PayloadVisibility,
  type QueueAdapter,
  type QueueCounts,
  type QueueEvent,
  type QueueInfo,
  type WorkerInfo,
} from "../core/types.js";

type BullMQ = typeof import("bullmq");
type BullQueue = import("bullmq").Queue;
type BullJob = import("bullmq").Job;
type Redis = import("ioredis").Redis;

export interface BullMQAdapterOptions {
  /** redis:// or rediss:// URL. */
  url: string;
  /** BullMQ key prefix. Default "bull". */
  prefix?: string;
  /** Explicit queue names. When omitted, queues are discovered by scanning `<prefix>:*:meta`. */
  queues?: string[];
  visibility?: PayloadVisibility;
  redactKeys?: string[];
}

async function loadBullMQ(): Promise<BullMQ> {
  try {
    return await import("bullmq");
  } catch {
    throw new OJError("QL_DRIVER_MISSING", "BullMQ support requires the `bullmq` package.", {
      hint: "npm install bullmq",
    });
  }
}

/**
 * Reads BullMQ state through BullMQ's own Queue API (never by rewriting keys directly), so
 * every operation respects BullMQ's Lua scripts and semantics.
 *
 * Dashboard connections use `enableOfflineQueue: false`: when Redis is down, commands fail
 * immediately and the UI shows the outage instead of hanging on a growing offline queue.
 */
export class BullMQAdapter implements QueueAdapter {
  readonly kind = "bullmq";
  readonly capabilities = {
    retry: true,
    remove: true,
    promote: true,
    pause: true,
    cancelActive: false,
    logs: true,
    workers: true,
  };
  private readonly queues = new Map<string, BullQueue>();
  private readonly prefix: string;
  private constructor(
    private readonly bull: BullMQ,
    private readonly redis: Redis,
    private readonly options: BullMQAdapterOptions,
  ) {
    this.prefix = options.prefix ?? "bull";
  }

  static async connect(options: BullMQAdapterOptions): Promise<BullMQAdapter> {
    const bull = await loadBullMQ();
    const { default: IORedis } = (await import("ioredis")) as unknown as {
      default: new (url: string, opts: object) => Redis;
    };
    const redis = new IORedis(options.url, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
      connectTimeout: 5_000,
    });
    // ioredis emits "error" on every failed reconnect; without a listener Node would crash.
    redis.on("error", () => {});
    try {
      await redis.connect();
    } catch (err) {
      redis.disconnect();
      throw new OJError(
        "QL_REDIS_UNAVAILABLE",
        `Could not connect to Redis: ${redactUrlCredentials((err as Error).message)}`,
        {
          hint: "Check the Redis URL and that the server is reachable.",
        },
      );
    }
    return new BullMQAdapter(bull, redis, options);
  }

  private queue(name: string): BullQueue {
    let q = this.queues.get(name);
    if (!q) {
      q = new this.bull.Queue(name, {
        connection: this.redis.duplicate({ enableOfflineQueue: false, maxRetriesPerRequest: 1 }),
        prefix: this.prefix,
      });
      q.on("error", () => {});
      this.queues.set(name, q);
    }
    return q;
  }

  private wrap<T>(fn: () => Promise<T>): Promise<T> {
    return fn().catch((err: Error) => {
      if (err instanceof OJError) throw err;
      throw new OJError(
        "QL_BACKEND_UNAVAILABLE",
        `Redis error: ${redactUrlCredentials(err.message)}`,
      );
    });
  }

  async listQueues(): Promise<string[]> {
    if (this.options.queues?.length) return [...this.options.queues].sort();
    return this.wrap(async () => {
      const names = new Set<string>();
      let cursor = "0";
      // SCAN is incremental and non-blocking, unlike KEYS.
      do {
        const [next, keys] = await this.redis.scan(
          cursor,
          "MATCH",
          `${this.prefix}:*:meta`,
          "COUNT",
          500,
        );
        cursor = next;
        for (const k of keys) names.add(k.slice(this.prefix.length + 1, -":meta".length));
      } while (cursor !== "0");
      return [...names].sort();
    });
  }

  async getQueue(name: string): Promise<QueueInfo> {
    return this.wrap(async () => {
      const q = this.queue(name);
      const raw = await q.getJobCounts(...JOB_STATES);
      const counts = Object.fromEntries(JOB_STATES.map((s) => [s, raw[s] ?? 0])) as QueueCounts;
      const [paused, workers] = await Promise.all([q.isPaused(), q.getWorkersCount()]);
      return { name, counts, paused, workers };
    });
  }

  private summary(job: BullJob, queue: string, state: JobState | "unknown"): JobSummary {
    return {
      id: String(job.id),
      queue,
      name: job.name,
      state,
      attemptsMade: job.attemptsMade,
      maxAttempts: job.opts.attempts,
      createdAt: job.timestamp,
      processedAt: job.processedOn,
      finishedAt: job.finishedOn,
      delay: job.delay || undefined,
      failedReason: job.failedReason || undefined,
      progress: job.progress as JobSummary["progress"],
      durationMs: job.finishedOn && job.processedOn ? job.finishedOn - job.processedOn : undefined,
    };
  }

  async listJobs(
    queue: string,
    state: JobState,
    start: number,
    end: number,
  ): Promise<JobSummary[]> {
    return this.wrap(async () => {
      const jobs = await this.queue(queue).getJobs(
        [state],
        start,
        end,
        state !== "completed" && state !== "failed",
      );
      return jobs.filter(Boolean).map((j) => this.summary(j, queue, state));
    });
  }

  async getJob(queue: string, id: string): Promise<JobDetail | undefined> {
    return this.wrap(async () => {
      const q = this.queue(queue);
      const job = await q.getJob(id);
      if (!job) return undefined;
      const [state, logs] = await Promise.all([job.getState(), q.getJobLogs(id, 0, 99)]);
      const visibility = this.options.visibility ?? "keys";
      return {
        ...this.summary(job, queue, (state as JobState) ?? "unknown"),
        data: applyVisibility(job.data, visibility, this.options.redactKeys),
        dataVisibility: visibility,
        returnValue:
          visibility === "full"
            ? job.returnvalue
            : applyVisibility(job.returnvalue, visibility, this.options.redactKeys),
        stacktrace: job.stacktrace ?? [],
        opts: {
          attempts: job.opts.attempts,
          backoff: job.opts.backoff,
          delay: job.opts.delay,
          priority: job.opts.priority,
          removeOnComplete: job.opts.removeOnComplete,
          removeOnFail: job.opts.removeOnFail,
        },
        logs: logs.logs,
      };
    });
  }

  /** Runs an action, then re-reads the job so success is only claimed once Redis confirms it. */
  private async act(
    queue: string,
    id: string,
    allowed: string[],
    action: (job: BullJob) => Promise<unknown>,
    expect: (state: string) => boolean,
    verb: string,
  ): Promise<ActionResult> {
    return this.wrap(async () => {
      const job = await this.queue(queue).getJob(id);
      if (!job) return { ok: false, state: "missing", message: "Job not found." };
      const before = await job.getState();
      if (!allowed.includes(before))
        return {
          ok: false,
          state: before as JobState,
          message: `Cannot ${verb} a job in state "${before}".`,
        };
      await action(job);
      const after = await this.queue(queue).getJob(id);
      const state = after ? await after.getState() : "missing";
      const ok = expect(state);
      return {
        ok,
        state: state as ActionResult["state"],
        message: ok
          ? `Job ${verb === "retry" ? "re-queued" : `${verb}d`} (now ${state}).`
          : `BullMQ did not confirm the ${verb}; job is ${state}.`,
      };
    });
  }

  retryJob(queue: string, id: string) {
    return this.act(
      queue,
      id,
      ["failed"],
      (j) => j.retry("failed"),
      (s) => ["waiting", "active", "completed", "delayed", "prioritized"].includes(s),
      "retry",
    );
  }

  removeJob(queue: string, id: string) {
    // Active jobs hold a lock owned by the worker; BullMQ refuses to remove them.
    return this.act(
      queue,
      id,
      ["waiting", "delayed", "failed", "completed", "prioritized", "paused"],
      (j) => j.remove(),
      (s) => s === "missing" || s === "unknown",
      "remove",
    );
  }

  promoteJob(queue: string, id: string) {
    return this.act(
      queue,
      id,
      ["delayed"],
      (j) => j.promote(),
      (s) => s !== "delayed",
      "promote",
    );
  }

  async pauseQueue(queue: string): Promise<ActionResult> {
    return this.wrap(async () => {
      await this.queue(queue).pause();
      const paused = await this.queue(queue).isPaused();
      return {
        ok: paused,
        message: paused ? "Queue paused." : "BullMQ did not confirm the pause.",
      };
    });
  }

  async resumeQueue(queue: string): Promise<ActionResult> {
    return this.wrap(async () => {
      await this.queue(queue).resume();
      const paused = await this.queue(queue).isPaused();
      return {
        ok: !paused,
        message: !paused ? "Queue resumed." : "BullMQ did not confirm the resume.",
      };
    });
  }

  async listWorkers(queue: string): Promise<WorkerInfo[]> {
    return this.wrap(async () => {
      const workers = await this.queue(queue).getWorkers();
      return workers.map((w) => ({
        id: String(w.id ?? w.name),
        name: w.name,
        queue,
        address: w.addr,
        ageSeconds: w.age !== undefined ? Number(w.age) : undefined,
        idleSeconds: w.idle !== undefined ? Number(w.idle) : undefined,
      }));
    });
  }

  async health() {
    const started = performance.now();
    try {
      await this.redis.ping();
      return { ok: true, latencyMs: performance.now() - started };
    } catch (err) {
      return { ok: false, error: redactUrlCredentials((err as Error).message) };
    }
  }

  async subscribe(queues: string[], listener: (e: QueueEvent) => void) {
    const names = queues.length ? queues : await this.listQueues();
    const all: Array<import("bullmq").QueueEvents> = [];
    for (const name of names) {
      // QueueEvents uses blocking XREAD, so it needs its own connection with an offline queue.
      const qe = new this.bull.QueueEvents(name, {
        connection: this.redis.duplicate({ enableOfflineQueue: true, maxRetriesPerRequest: null }),
        prefix: this.prefix,
      });
      qe.on("error", () => {});
      const forward =
        (type: QueueEvent["type"]) => (args: { jobId?: string; failedReason?: string }) =>
          listener({
            type,
            queue: name,
            jobId: args?.jobId,
            failedReason: args?.failedReason,
            at: Date.now(),
          });
      for (const t of [
        "waiting",
        "active",
        "completed",
        "failed",
        "delayed",
        "progress",
        "stalled",
        "removed",
        "paused",
        "resumed",
      ] as const)
        qe.on(t, forward(t) as never);
      all.push(qe);
    }
    return async () => {
      await Promise.all(all.map((q) => q.close().catch(() => {})));
    };
  }

  async close() {
    await Promise.all([...this.queues.values()].map((q) => q.close().catch(() => {})));
    this.redis.disconnect();
  }
}
