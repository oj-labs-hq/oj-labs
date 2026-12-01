import { describe, expect, it } from "vitest";
import { QueueLensClient, parseConfig, startQueueLens } from "@oj-labs/queuelens";
import { connectionFromEnv, createQueues, startWorkers } from "../src/queues.js";

/**
 * End-to-end: real BullMQ producers and workers on Redis, observed by a real QueueLens server.
 * Requires REDIS_URL (CI starts a Redis service). It is skipped, never mocked, without Redis.
 */
describe.skipIf(!process.env.REDIS_URL)("BullMQ + QueueLens (real Redis)", () => {
  it("observes jobs, failures and retries through the QueueLens API", async () => {
    const connection = connectionFromEnv();
    const queues = createQueues(connection);
    await queues.emails.obliterate({ force: true });
    const workers = startWorkers(connection);
    const lens = await startQueueLens({
      config: parseConfig({
        port: 0,
        pollIntervalSeconds: 1,
        apps: [{ name: "example", queues: ["emails", "reports"] }],
      }),
      env: process.env,
    });
    try {
      for (let i = 0; i < 20; i++)
        await queues.emails.add("send-welcome", { to: `u${i}@example.com` }, { attempts: 1 });
      const client = new QueueLensClient({ url: lens.url, token: lens.adminToken });
      let info = await client.queue("example", "emails");
      for (let i = 0; i < 100 && info.counts.completed + info.counts.failed < 20; i++) {
        await new Promise((r) => setTimeout(r, 100));
        info = await client.queue("example", "emails");
      }
      expect(info.counts.completed + info.counts.failed).toBe(20);
      const failed = await client.jobs("example", "emails", "failed");
      if (failed.length) {
        const result = await client.retry("example", "emails", failed[0]!.id);
        expect(result.ok).toBe(true);
      }
      const job = await client.job(
        "example",
        "emails",
        (await client.jobs("example", "emails", "completed"))[0]!.id,
      );
      expect(job.data).toEqual({ to: "<string>" });
    } finally {
      await lens.close();
      await Promise.all(workers.map((w) => w.close()));
      await Promise.all(Object.values(queues).map((q) => q.close()));
    }
  });
});
