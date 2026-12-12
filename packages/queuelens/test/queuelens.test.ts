import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { BullMQAdapter, hasPausedJobState } from "../src/adapters/bullmq.js";
import { MemoryQueueAdapter } from "../src/adapters/memory.js";
import { AlertManager, type AlertNotification } from "../src/core/alerts.js";
import { parseConfig } from "../src/core/config.js";
import {
  MemoryMetricsStore,
  MetricsCollector,
  PostgresMetricsStore,
  percentile,
  type MetricPoint,
} from "../src/core/metrics.js";
import { applyVisibility } from "../src/core/payload.js";
import type { QueueAdapter } from "../src/core/types.js";
import { startQueueLens, type QueueLens } from "../src/server/index.js";
import { QueueLensService } from "../src/server/service.js";
import { QueueLensClient } from "../src/client.js";

const waitFor = async (cond: () => boolean | Promise<boolean>, timeout = 5000) => {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeout) throw new Error("condition not met");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

/**
 * Adapter contract. Runs against the in-memory adapter always, and against BullMQ + Redis when
 * REDIS_URL is set (CI provides a Redis service; locally: docker compose up redis).
 */
function contract(
  name: string,
  setup: () => Promise<{
    adapter: QueueAdapter;
    add: (
      q: string,
      n: string,
      d: unknown,
      o?: { attempts?: number; delay?: number },
    ) => Promise<string>;
    work: (q: string, fn: (d: unknown) => Promise<unknown>) => Promise<() => Promise<void>>;
  }>,
) {
  describe(`${name} adapter contract`, () => {
    it("discovers queues, counts jobs and lists them by state", async () => {
      const { adapter, add } = await setup();
      const q = `contract-${Date.now()}`;
      await add(q, "a", { n: 1 });
      await add(q, "b", { n: 2 });
      await add(q, "c", {}, { delay: 60_000 });
      await waitFor(async () => (await adapter.listQueues()).includes(q));
      const info = await adapter.getQueue(q);
      expect(info.counts.waiting).toBe(2);
      expect(info.counts.delayed).toBe(1);
      expect((await adapter.listJobs(q, "waiting", 0, 10)).map((j) => j.name).sort()).toEqual([
        "a",
        "b",
      ]);
    });

    it("records failures and only reports a retry once confirmed", async () => {
      const { adapter, add, work } = await setup();
      const q = `fail-${Date.now()}`;
      let calls = 0;
      const stop = await work(q, async () => {
        calls++;
        if (calls === 1) throw new Error("boom");
        return "ok";
      });
      const id = await add(q, "job", { secret: "x" }, { attempts: 1 });
      await waitFor(async () => (await adapter.getQueue(q)).counts.failed === 1);
      const failed = await adapter.getJob(q, id);
      expect(failed).toMatchObject({ state: "failed", failedReason: "boom", attemptsMade: 1 });
      expect(failed!.stacktrace.length).toBeGreaterThan(0);
      const r = await adapter.retryJob(q, id);
      expect(r.ok).toBe(true);
      await waitFor(async () => (await adapter.getJob(q, id))?.state === "completed");
      await stop();
    });

    it("refuses invalid actions instead of pretending they worked", async () => {
      const { adapter, add } = await setup();
      const q = `refuse-${Date.now()}`;
      const id = await add(q, "job", {});
      expect(await adapter.retryJob(q, id)).toMatchObject({ ok: false, state: "waiting" });
      expect(await adapter.promoteJob(q, id)).toMatchObject({ ok: false });
      expect(await adapter.retryJob(q, "does-not-exist")).toMatchObject({
        ok: false,
        state: "missing",
      });
    });

    it("promotes delayed jobs, removes waiting jobs, pauses and resumes", async () => {
      const { adapter, add } = await setup();
      const q = `ops-${Date.now()}`;
      const delayed = await add(q, "later", {}, { delay: 60_000 });
      const waiting = await add(q, "now", {});
      expect((await adapter.promoteJob(q, delayed)).ok).toBe(true);
      expect((await adapter.removeJob(q, waiting)).ok).toBe(true);
      expect(await adapter.getJob(q, waiting)).toBeUndefined();
      expect((await adapter.pauseQueue(q)).ok).toBe(true);
      expect((await adapter.getQueue(q)).paused).toBe(true);
      expect((await adapter.resumeQueue(q)).ok).toBe(true);
    });

    it("reports the pending jobs of a paused queue as paused, and as waiting once resumed", async () => {
      const { adapter, add } = await setup();
      const q = `paused-${Date.now()}`;
      const first = await add(q, "a", {});
      await add(q, "b", {});
      expect((await adapter.pauseQueue(q)).ok).toBe(true);
      const paused = await adapter.getQueue(q);
      expect(paused).toMatchObject({ paused: true });
      expect(paused.counts).toMatchObject({ waiting: 0, paused: 2 });
      expect(await adapter.listJobs(q, "waiting", 0, 10)).toEqual([]);
      const listed = await adapter.listJobs(q, "paused", 0, 10);
      expect(listed.map((j) => j.name).sort()).toEqual(["a", "b"]);
      expect(listed.every((j) => j.state === "paused")).toBe(true);
      expect(await adapter.getJob(q, first)).toMatchObject({ state: "paused" });
      expect(await adapter.removeJob(q, first)).toMatchObject({ ok: true });
      expect((await adapter.resumeQueue(q)).ok).toBe(true);
      expect((await adapter.getQueue(q)).counts).toMatchObject({ waiting: 1, paused: 0 });
      expect(await adapter.listJobs(q, "paused", 0, 10)).toEqual([]);
      expect((await adapter.listJobs(q, "waiting", 0, 10)).map((j) => j.state)).toEqual([
        "waiting",
      ]);
    });

    it("hides payload values by default", async () => {
      const { adapter, add } = await setup();
      const q = `payload-${Date.now()}`;
      const id = await add(q, "email", { to: "sam@example.com", amount: 42 });
      const job = await adapter.getJob(q, id);
      expect(job!.data).toEqual({ to: "<string>", amount: "<number>" });
      expect(JSON.stringify(job)).not.toContain("sam@example.com");
    });

    it("reports workers", async () => {
      const { adapter, work } = await setup();
      const q = `workers-${Date.now()}`;
      const stop = await work(q, async () => undefined);
      await waitFor(async () => (await adapter.listWorkers(q)).length === 1);
      await stop();
    });
  });
}

contract("memory", async () => {
  const adapter = new MemoryQueueAdapter();
  cleanups.push(() => adapter.close());
  return {
    adapter,
    add: (q, n, d, o) => adapter.add(q, n, d, o),
    work: async (q, fn) => {
      const stop = adapter.process(q, (job) => fn(job.data));
      return async () => stop();
    },
  };
});

if (process.env.REDIS_URL) {
  contract("bullmq (real Redis)", async () => {
    const { Queue, Worker } = await import("bullmq");
    const url = new URL(process.env.REDIS_URL!);
    const connection = {
      host: url.hostname,
      port: Number(url.port || 6379),
      password: url.password || undefined,
      maxRetriesPerRequest: null,
    };
    const adapter = await BullMQAdapter.connect({ url: process.env.REDIS_URL!, prefix: "qltest" });
    const queues: Array<{ close(): Promise<void> }> = [];
    cleanups.push(async () => {
      await Promise.all(queues.map((q) => q.close()));
      await adapter.close();
    });
    return {
      adapter,
      add: async (q, n, d, o) => {
        const queue = new Queue(q, { connection, prefix: "qltest" });
        queues.push(queue);
        return String((await queue.add(n, d, { attempts: o?.attempts ?? 1, delay: o?.delay })).id);
      },
      work: async (q, fn) => {
        const w = new Worker(q, (job) => fn(job.data), { connection, prefix: "qltest" });
        await w.waitUntilReady();
        return () => w.close();
      },
    };
  });
} else {
  describe.skip("bullmq (real Redis) adapter contract — set REDIS_URL to run", () => {
    it("requires Redis", () => undefined);
  });
}

describe("BullMQ version detection", () => {
  it("knows whether the installed BullMQ has a paused job state (5) or not (6)", async () => {
    // bullmq's exports map hides package.json, so walk up from its entry point.
    let dir = dirname(createRequire(import.meta.url).resolve("bullmq"));
    let pkg: { name?: string; version?: string } = {};
    while (pkg.name !== "bullmq") {
      const file = join(dir, "package.json");
      if (existsSync(file)) pkg = JSON.parse(readFileSync(file, "utf8")) as typeof pkg;
      if (pkg.name === "bullmq") break;
      if (dirname(dir) === dir) throw new Error("bullmq package.json not found");
      dir = dirname(dir);
    }
    const version = pkg.version!;
    const major = Number(version.split(".")[0]);
    if (process.env.EXPECT_BULLMQ_MAJOR)
      expect(major).toBe(Number(process.env.EXPECT_BULLMQ_MAJOR));
    expect(hasPausedJobState(await import("bullmq"))).toBe(major < 6);
  });
});

describe("BullMQ connection failures", () => {
  it("fails fast with a clear, credential-free error when Redis is unreachable", async () => {
    const err = await BullMQAdapter.connect({ url: "redis://:hunter2@127.0.0.1:1" }).catch(
      (e: Error) => e,
    );
    expect(err).toMatchObject({ code: "QL_REDIS_UNAVAILABLE" });
    expect(String((err as Error).message)).not.toContain("hunter2");
  });
});

describe("metrics", () => {
  it("computes throughput and duration percentiles from finished jobs without double counting", async () => {
    let now = Date.parse("2026-11-01T10:00:30Z");
    const adapter = new MemoryQueueAdapter({ now: () => now });
    cleanups.push(() => adapter.close());
    const store = new MemoryMetricsStore();
    const collector = new MetricsCollector("app", adapter, store, () => now);
    adapter.process("q", async (job) => {
      now += (job.data as { ms: number }).ms;
      if ((job.data as { fail?: boolean }).fail) throw new Error("x");
    });
    for (const ms of [10, 20, 30, 40]) await adapter.add("q", "j", { ms });
    await adapter.add("q", "j", { ms: 5, fail: true });
    await waitFor(
      async () =>
        (await adapter.getQueue("q")).counts.completed === 4 &&
        (await adapter.getQueue("q")).counts.failed === 1,
    );
    await collector.poll(["q"]);
    await collector.poll(["q"]);
    const points = await store.query({ since: 0 });
    const total = points.reduce((s, p) => ({ c: s.c + p.completed, f: s.f + p.failed }), {
      c: 0,
      f: 0,
    });
    expect(total).toEqual({ c: 4, f: 1 });
    const withDurations = points.find((p) => p.p95 !== undefined)!;
    expect(withDurations.p95).toBeGreaterThanOrEqual(30);
  });

  it("percentile uses nearest-rank", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([], 50)).toBeUndefined();
  });

  it("persists to PostgreSQL (PGlite) with upserts, filtering and retention pruning", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const store = new PostgresMetricsStore(new PGlite());
    await store.migrate();
    const base: MetricPoint = {
      ts: 1_700_000_040_000,
      app: "a",
      queue: "q",
      completed: 1,
      failed: 0,
      waiting: 0,
      active: 0,
      delayed: 0,
    };
    await store.upsert([base, { ...base, queue: "other" }]);
    await store.upsert([{ ...base, completed: 5, p95: 12.5 }]);
    const rows = await store.query({ app: "a", queue: "q", since: 0 });
    expect(rows).toEqual([{ ...base, completed: 5, p95: 12.5, p50: undefined, avg: undefined }]);
    expect(await store.prune(base.ts + 1)).toBe(2);
  });
});

describe("alerts", () => {
  const point = (failed: number, completed = 10): MetricPoint => ({
    ts: Date.now() - 30_000,
    app: "a",
    queue: "q",
    completed,
    failed,
    waiting: 0,
    active: 0,
    delayed: 0,
  });

  it("fires once on threshold breach, respects cooldown, and resolves", async () => {
    const sent: AlertNotification[] = [];
    let now = Date.now();
    const mgr = new AlertManager(
      [
        {
          name: "failures",
          metric: "failed_count",
          threshold: 3,
          windowMinutes: 5,
          cooldownMinutes: 10,
        },
      ],
      [async (n) => void sent.push(n)],
      () => now,
    );
    const input = (failed: number) => ({
      app: "a",
      queues: ["q"],
      points: [{ ...point(failed), ts: now - 30_000 }],
      workers: { q: 1 },
      waiting: { q: 0 },
      backendOk: true,
    });
    await mgr.evaluate(input(5));
    await mgr.evaluate(input(6));
    expect(sent.map((s) => s.status)).toEqual(["firing"]);
    now += 11 * 60_000;
    await mgr.evaluate(input(6));
    expect(sent.map((s) => s.status)).toEqual(["firing", "firing"]);
    await mgr.evaluate(input(0));
    expect(sent.map((s) => s.status)).toEqual(["firing", "firing", "resolved"]);
  });

  it("detects backlogs without workers and backend outages", async () => {
    const sent: AlertNotification[] = [];
    const mgr = new AlertManager(
      [
        { name: "idle", metric: "no_workers", threshold: 0, windowMinutes: 1, cooldownMinutes: 0 },
        {
          name: "down",
          metric: "backend_down",
          threshold: 0,
          windowMinutes: 1,
          cooldownMinutes: 0,
        },
      ],
      [async (n) => void sent.push(n)],
    );
    await mgr.evaluate({
      app: "a",
      queues: ["q"],
      points: [],
      workers: { q: 0 },
      waiting: { q: 12 },
      backendOk: false,
    });
    expect(sent.map((s) => s.rule).sort()).toEqual(["down", "idle"]);
  });

  it("delivers Slack-compatible webhooks and survives notifier failures", async () => {
    const received: unknown[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push(JSON.parse(body));
        res.end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => server.close(() => r())));
    const adapter = new MemoryQueueAdapter();
    adapter.createQueue("q");
    const svc = new QueueLensService({
      apps: [{ name: "a", adapter }],
      alertRules: [
        {
          name: "down",
          metric: "backend_down",
          threshold: 0,
          windowMinutes: 1,
          cooldownMinutes: 0,
        },
      ],
      alertWebhookUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`,
      notifiers: [
        async () => {
          throw new Error("broken notifier");
        },
      ],
    });
    cleanups.push(() => svc.close());
    adapter.failing = true;
    await svc.pollAll();
    expect(received[0]).toMatchObject({
      status: "firing",
      rule: "down",
      text: expect.stringContaining("[QueueLens]"),
    });
  });
});

describe("service resilience", () => {
  it("keeps serving when a backend goes down and recovers when it returns", async () => {
    const healthy = new MemoryQueueAdapter();
    const flaky = new MemoryQueueAdapter();
    healthy.createQueue("a");
    flaky.createQueue("b");
    const svc = new QueueLensService({
      apps: [
        { name: "one", adapter: healthy },
        { name: "two", adapter: flaky },
      ],
    });
    cleanups.push(() => svc.close());
    await svc.pollAll();
    flaky.failing = true;
    await svc.pollAll();
    const status = svc.status();
    expect(status.find((s) => s.name === "one")).toMatchObject({ connected: true });
    expect(status.find((s) => s.name === "two")).toMatchObject({
      connected: false,
      error: expect.stringContaining("outage"),
    });
    await expect(svc.queue("two", "b")).rejects.toMatchObject({ code: "QL_BACKEND_UNAVAILABLE" });
    flaky.failing = false;
    await svc.pollAll();
    expect(svc.status().find((s) => s.name === "two")!.connected).toBe(true);
  });

  it("handles worker disconnection: jobs wait and the worker count drops", async () => {
    const adapter = new MemoryQueueAdapter();
    const svc = new QueueLensService({ apps: [{ name: "a", adapter }] });
    cleanups.push(() => svc.close());
    const stop = adapter.process("q", async () => undefined);
    await svc.pollAll();
    expect((await svc.queue("a", "q")).workers).toBe(1);
    stop();
    await adapter.add("q", "j", {});
    await svc.pollAll();
    expect(await svc.queue("a", "q")).toMatchObject({
      workers: 0,
      counts: expect.objectContaining({ waiting: 1 }),
    });
  });

  it("records per-job execution history from live events", async () => {
    const adapter = new MemoryQueueAdapter();
    const svc = new QueueLensService({ apps: [{ name: "a", adapter, queues: ["q"] }] });
    cleanups.push(() => svc.close());
    adapter.createQueue("q");
    await svc.start();
    let n = 0;
    adapter.process("q", async () => {
      if (n++ === 0) throw new Error("first attempt");
    });
    const id = await adapter.add("q", "j", {}, { attempts: 2 });
    await waitFor(async () => (await adapter.getJob("q", id))?.state === "completed");
    const job = await svc.job("a", "q", id);
    expect(job!.history.map((h) => h.type)).toEqual([
      "waiting",
      "active",
      "waiting",
      "active",
      "completed",
    ]);
  });
});

describe("HTTP API and dashboard security", () => {
  async function boot(
    env: Record<string, string> = {},
  ): Promise<{ lens: QueueLens; adapter: MemoryQueueAdapter }> {
    const adapter = new MemoryQueueAdapter();
    adapter.createQueue("emails");
    const lens = await startQueueLens({
      config: parseConfig({ port: 0, pollIntervalSeconds: 60 }),
      apps: [{ name: "default", adapter }],
      env: { QUEUELENS_VIEWER_TOKEN: "viewer-token-123", ...env },
    });
    cleanups.push(() => lens.close());
    return { lens, adapter };
  }

  it("rejects unauthenticated access but exposes a minimal health check", async () => {
    const { lens } = await boot();
    expect((await fetch(`${lens.url}api/overview`)).status).toBe(401);
    const health = await fetch(`${lens.url}healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, apps: [{ name: "default", connected: true }] });
  });

  it("lets viewers read but only admins act, and requires the anti-CSRF header", async () => {
    const { lens, adapter } = await boot();
    adapter.process("emails", async () => {
      throw new Error("smtp down");
    });
    const id = await adapter.add("emails", "send", {});
    await waitFor(async () => (await adapter.getJob("emails", id))?.state === "failed");
    const viewer = new QueueLensClient({ url: lens.url, token: "viewer-token-123" });
    expect((await viewer.jobs("default", "emails", "failed")).map((j) => j.id)).toEqual([id]);
    await expect(viewer.retry("default", "emails", id)).rejects.toMatchObject({ status: 403 });
    const noHeader = await fetch(`${lens.url}api/jobs/default/emails/${id}/retry`, {
      method: "POST",
      headers: { authorization: `Bearer ${lens.adminToken}` },
    });
    expect(noHeader.status).toBe(403);
    const admin = new QueueLensClient({ url: lens.url, token: lens.adminToken });
    const r = await admin.retry("default", "emails", id);
    expect(r).toMatchObject({ ok: true, state: "waiting" });
  });

  it("returns 409 with the real state when an action is not possible", async () => {
    const { lens, adapter } = await boot();
    const id = await adapter.add("emails", "send", {});
    const res = await fetch(`${lens.url}api/jobs/default/emails/${id}/retry`, {
      method: "POST",
      headers: { authorization: `Bearer ${lens.adminToken}`, "x-queuelens": "1" },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, state: "waiting" });
  });

  it("returns 503 for queues whose backend is down", async () => {
    const { lens, adapter } = await boot();
    adapter.failing = true;
    const res = await fetch(`${lens.url}api/queues/default/emails`, {
      headers: { authorization: `Bearer ${lens.adminToken}` },
    });
    expect(res.status).toBe(503);
  });

  it("logs in via URL token into an HttpOnly cookie and authenticates WebSockets", async () => {
    const { lens } = await boot();
    const login = await fetch(lens.loginUrl, { redirect: "manual" });
    expect(login.status).toBe(302);
    expect(login.headers.get("set-cookie")).toMatch(/ql_token=.*HttpOnly.*SameSite=Strict/);
    const origin = lens.url.slice(0, -1);
    const wsUrl = `${lens.url.replace("http", "ws")}api/live`;
    const denied = await new Promise<number>((r) => {
      const ws = new WebSocket(wsUrl, { origin });
      ws.on("unexpected-response", (_q, res) => r(res.statusCode!));
      ws.on("open", () => r(101));
    });
    expect(denied).toBe(401);
    const ws = new WebSocket(wsUrl, {
      origin,
      headers: { cookie: login.headers.get("set-cookie")!.split(";")[0]! },
    });
    await new Promise((r) => ws.on("open", r));
    ws.close();
  });

  it("starts in demo mode without Redis and labels it", async () => {
    const lens = await startQueueLens({ config: parseConfig({ port: 0 }), demo: true, env: {} });
    cleanups.push(() => lens.close());
    const session = await (
      await fetch(`${lens.url}api/session`, {
        headers: { authorization: `Bearer ${lens.adminToken}` },
      })
    ).json();
    expect(session).toMatchObject({ role: "admin", mode: "demo", payloads: "keys" });
    expect(lens.service.status()[0]!.queues.map((q) => q.name)).toEqual([
      "emails",
      "reports",
      "webhooks",
    ]);
  });

  it("requires a Redis URL outside demo mode", async () => {
    await expect(
      startQueueLens({ config: parseConfig({ port: 0 }), env: {} }),
    ).rejects.toMatchObject({ code: "QL_REDIS_URL_MISSING" });
  });
});

describe("payload visibility", () => {
  it("supports keys, redacted and full", () => {
    const data = { email: "a@b.c", password: "pw", nested: { token: "t", n: 1 } };
    expect(applyVisibility(data, "keys")).toEqual({
      email: "<string>",
      password: "<string>",
      nested: { token: "<string>", n: "<number>" },
    });
    expect(applyVisibility(data, "redacted")).toEqual({
      email: "a@b.c",
      password: "[REDACTED]",
      nested: { token: "[REDACTED]", n: 1 },
    });
    expect(applyVisibility(data, "full")).toBe(data);
  });
});
