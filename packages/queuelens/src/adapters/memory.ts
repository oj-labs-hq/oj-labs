import { EventEmitter } from "node:events";
import { OJError } from "@oj-labs/shared";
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

interface MemJob {
  id: string;
  queue: string;
  name: string;
  data: unknown;
  state: JobState;
  attemptsMade: number;
  maxAttempts: number;
  backoffMs: number;
  createdAt: number;
  processedAt?: number;
  finishedAt?: number;
  runAt: number;
  failedReason?: string;
  stacktrace: string[];
  returnValue?: unknown;
  progress?: number;
  logs: string[];
}

export type Processor = (job: {
  id: string;
  name: string;
  data: unknown;
  attemptsMade: number;
  log: (msg: string) => void;
  progress: (n: number) => void;
}) => Promise<unknown>;

/**
 * A small but real in-process job queue: delays, priorities by insertion, retries with fixed
 * backoff, concurrency-limited workers, pause/resume. It exists for QueueLens' own tests and for
 * `queuelens start --demo`, so the dashboard can be explored without Redis. It is not a
 * production queue and is labelled "demo" everywhere it appears.
 */
export class MemoryQueueAdapter implements QueueAdapter {
  readonly kind = "memory";
  readonly capabilities = {
    retry: true,
    remove: true,
    promote: true,
    pause: true,
    cancelActive: false,
    logs: true,
    workers: true,
  };
  private readonly jobs = new Map<string, MemJob>();
  private readonly queues = new Set<string>();
  private readonly paused = new Set<string>();
  private readonly workers: Array<{
    id: string;
    queue: string;
    concurrency: number;
    running: number;
    processor: Processor;
    startedAt: number;
    lastActive: number;
  }> = [];
  private readonly events = new EventEmitter();
  private seq = 0;
  private timer?: NodeJS.Timeout;
  private closed = false;
  /** Simulate a backend outage (used to test Redis-failure handling paths). */
  failing = false;

  constructor(
    private readonly options: { visibility?: PayloadVisibility; now?: () => number } = {},
  ) {}

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  private ensureUp() {
    if (this.failing)
      throw new OJError("QL_BACKEND_UNAVAILABLE", "Queue backend unavailable (simulated outage).");
  }

  private emit(e: Omit<QueueEvent, "at">) {
    this.events.emit("event", { ...e, at: this.now() });
  }

  createQueue(name: string) {
    this.queues.add(name);
  }

  async add(
    queue: string,
    name: string,
    data: unknown,
    opts: { delay?: number; attempts?: number; backoffMs?: number } = {},
  ): Promise<string> {
    this.ensureUp();
    this.queues.add(queue);
    const id = String(++this.seq);
    const now = this.now();
    const delayed = (opts.delay ?? 0) > 0;
    this.jobs.set(`${queue}:${id}`, {
      id,
      queue,
      name,
      data,
      state: delayed ? "delayed" : "waiting",
      attemptsMade: 0,
      maxAttempts: opts.attempts ?? 1,
      backoffMs: opts.backoffMs ?? 0,
      createdAt: now,
      runAt: now + (opts.delay ?? 0),
      stacktrace: [],
      logs: [],
    });
    this.emit({ type: delayed ? "delayed" : "waiting", queue, jobId: id });
    this.schedule();
    return id;
  }

  /** Registers a worker. Returns a function that stops it (the worker "disconnects"). */
  process(queue: string, processor: Processor, concurrency = 1): () => void {
    this.queues.add(queue);
    const w = {
      id: `worker-${this.workers.length + 1}`,
      queue,
      concurrency,
      running: 0,
      processor,
      startedAt: this.now(),
      lastActive: this.now(),
    };
    this.workers.push(w);
    this.schedule();
    return () => {
      const i = this.workers.indexOf(w);
      if (i >= 0) this.workers.splice(i, 1);
    };
  }

  private schedule() {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), 5);
    this.timer.unref?.();
  }

  private tick() {
    const now = this.now();
    for (const job of this.jobs.values()) {
      if (job.state === "delayed" && job.runAt <= now) {
        job.state = "waiting";
        this.emit({ type: "waiting", queue: job.queue, jobId: job.id });
      }
    }
    for (const w of this.workers) {
      if (this.paused.has(w.queue)) continue;
      while (w.running < w.concurrency) {
        const next = [...this.jobs.values()].find(
          (j) => j.queue === w.queue && j.state === "waiting",
        );
        if (!next) break;
        void this.run(w, next);
      }
    }
    const pendingDelayed = [...this.jobs.values()].some((j) => j.state === "delayed");
    if (pendingDelayed && !this.closed) {
      this.timer = setTimeout(() => this.tick(), 20);
      this.timer.unref?.();
    }
  }

  private async run(w: (typeof this.workers)[number], job: MemJob) {
    w.running++;
    w.lastActive = this.now();
    job.state = "active";
    job.processedAt = this.now();
    job.attemptsMade++;
    this.emit({ type: "active", queue: job.queue, jobId: job.id });
    try {
      job.returnValue = await w.processor({
        id: job.id,
        name: job.name,
        data: job.data,
        attemptsMade: job.attemptsMade,
        log: (m) => job.logs.push(m),
        progress: (n) => {
          job.progress = n;
          this.emit({ type: "progress", queue: job.queue, jobId: job.id });
        },
      });
      job.state = "completed";
      job.finishedAt = this.now();
      this.emit({ type: "completed", queue: job.queue, jobId: job.id });
    } catch (err) {
      job.failedReason = (err as Error).message;
      job.stacktrace.push((err as Error).stack ?? String(err));
      job.finishedAt = this.now();
      if (job.attemptsMade < job.maxAttempts) {
        job.state = job.backoffMs > 0 ? "delayed" : "waiting";
        job.runAt = this.now() + job.backoffMs;
        this.emit({ type: job.state, queue: job.queue, jobId: job.id });
      } else {
        job.state = "failed";
        this.emit({
          type: "failed",
          queue: job.queue,
          jobId: job.id,
          failedReason: job.failedReason,
        });
      }
    } finally {
      w.running--;
      this.schedule();
    }
  }

  private find(queue: string, id: string): MemJob | undefined {
    return this.jobs.get(`${queue}:${id}`);
  }

  private summary(j: MemJob): JobSummary {
    return {
      id: j.id,
      queue: j.queue,
      name: j.name,
      // Like BullMQ 5, pending jobs of a paused queue are "paused".
      state: j.state === "waiting" && this.paused.has(j.queue) ? "paused" : j.state,
      attemptsMade: j.attemptsMade,
      maxAttempts: j.maxAttempts,
      createdAt: j.createdAt,
      processedAt: j.processedAt,
      finishedAt: j.state === "completed" || j.state === "failed" ? j.finishedAt : undefined,
      delay: j.state === "delayed" ? Math.max(0, j.runAt - this.now()) : undefined,
      failedReason: j.failedReason,
      progress: j.progress,
      durationMs:
        (j.state === "completed" || j.state === "failed") && j.finishedAt && j.processedAt
          ? j.finishedAt - j.processedAt
          : undefined,
    };
  }

  async listQueues() {
    this.ensureUp();
    return [...this.queues].sort();
  }

  async getQueue(queue: string): Promise<QueueInfo> {
    this.ensureUp();
    if (!this.queues.has(queue))
      throw new OJError("QL_QUEUE_NOT_FOUND", `Queue "${queue}" not found.`);
    const counts = Object.fromEntries(JOB_STATES.map((s) => [s, 0])) as QueueCounts;
    for (const j of this.jobs.values()) if (j.queue === queue) counts[j.state]++;
    if (this.paused.has(queue)) {
      counts.paused = counts.waiting;
      counts.waiting = 0;
    }
    return {
      name: queue,
      counts,
      paused: this.paused.has(queue),
      workers: this.workers.filter((w) => w.queue === queue).length,
    };
  }

  async listJobs(queue: string, state: JobState, start: number, end: number) {
    this.ensureUp();
    // Pending jobs are listed under "paused" while the queue is paused, else under "waiting".
    if (
      (state === "waiting" || state === "paused") &&
      (state === "paused") !== this.paused.has(queue)
    )
      return [];
    const effective = state === "paused" ? "waiting" : state;
    const list = [...this.jobs.values()]
      .filter((j) => j.queue === queue && j.state === effective)
      .sort((a, b) => b.createdAt - a.createdAt || Number(b.id) - Number(a.id));
    return list.slice(start, end + 1).map((j) => this.summary(j));
  }

  async getJob(queue: string, id: string): Promise<JobDetail | undefined> {
    this.ensureUp();
    const j = this.find(queue, id);
    if (!j) return undefined;
    const visibility = this.options.visibility ?? "keys";
    return {
      ...this.summary(j),
      data: applyVisibility(j.data, visibility),
      dataVisibility: visibility,
      returnValue: j.returnValue,
      stacktrace: [...j.stacktrace],
      opts: { attempts: j.maxAttempts, backoff: j.backoffMs },
      logs: [...j.logs],
    };
  }

  async retryJob(queue: string, id: string): Promise<ActionResult> {
    this.ensureUp();
    const j = this.find(queue, id);
    if (!j) return { ok: false, state: "missing", message: "Job not found." };
    if (j.state !== "failed")
      return {
        ok: false,
        state: j.state,
        message: `Only failed jobs can be retried (job is ${j.state}).`,
      };
    j.state = "waiting";
    j.failedReason = undefined;
    j.maxAttempts = j.attemptsMade + 1;
    this.emit({ type: "waiting", queue, jobId: id });
    this.schedule();
    return { ok: true, state: "waiting", message: "Job moved back to waiting." };
  }

  async removeJob(queue: string, id: string): Promise<ActionResult> {
    this.ensureUp();
    const j = this.find(queue, id);
    if (!j) return { ok: false, state: "missing", message: "Job not found." };
    if (j.state === "active")
      return {
        ok: false,
        state: "active",
        message: "Active jobs cannot be removed; wait for the worker to finish.",
      };
    this.jobs.delete(`${queue}:${id}`);
    this.emit({ type: "removed", queue, jobId: id });
    return { ok: true, state: "missing", message: "Job removed." };
  }

  async promoteJob(queue: string, id: string): Promise<ActionResult> {
    this.ensureUp();
    const j = this.find(queue, id);
    if (!j) return { ok: false, state: "missing", message: "Job not found." };
    if (j.state !== "delayed")
      return { ok: false, state: j.state, message: "Only delayed jobs can be promoted." };
    j.state = "waiting";
    j.runAt = this.now();
    this.emit({ type: "waiting", queue, jobId: id });
    this.schedule();
    return { ok: true, state: "waiting", message: "Job promoted to waiting." };
  }

  async pauseQueue(queue: string): Promise<ActionResult> {
    this.ensureUp();
    this.paused.add(queue);
    this.emit({ type: "paused", queue });
    return { ok: true, message: "Queue paused." };
  }

  async resumeQueue(queue: string): Promise<ActionResult> {
    this.ensureUp();
    this.paused.delete(queue);
    this.emit({ type: "resumed", queue });
    this.schedule();
    return { ok: true, message: "Queue resumed." };
  }

  async listWorkers(queue: string): Promise<WorkerInfo[]> {
    this.ensureUp();
    const now = this.now();
    return this.workers
      .filter((w) => w.queue === queue)
      .map((w) => ({
        id: w.id,
        name: w.id,
        queue,
        address: "in-process",
        ageSeconds: Math.round((now - w.startedAt) / 1000),
        idleSeconds: w.running > 0 ? 0 : Math.round((now - w.lastActive) / 1000),
      }));
  }

  async health() {
    return this.failing ? { ok: false, error: "simulated outage" } : { ok: true, latencyMs: 0 };
  }

  async subscribe(queues: string[], listener: (e: QueueEvent) => void) {
    const filter = (e: QueueEvent) => {
      if (queues.length === 0 || queues.includes(e.queue)) listener(e);
    };
    this.events.on("event", filter);
    return async () => void this.events.off("event", filter);
  }

  async close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.events.removeAllListeners();
  }
}
