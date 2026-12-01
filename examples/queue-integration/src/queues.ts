import { Queue, Worker, type ConnectionOptions } from "bullmq";

export function connectionFromEnv(): ConnectionOptions {
  const url = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    password: url.password || undefined,
    maxRetriesPerRequest: null,
  };
}

export const QUEUES = ["emails", "reports"] as const;

export function createQueues(connection: ConnectionOptions) {
  return {
    emails: new Queue("emails", {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    }),
    reports: new Queue("reports", {
      connection,
      defaultJobOptions: { attempts: 1, removeOnComplete: 100 },
    }),
  };
}

/** Workers with realistic behaviour: variable latency and occasional failures. */
export function startWorkers(connection: ConnectionOptions) {
  const emails = new Worker(
    "emails",
    async (job) => {
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 200));
      if (Math.random() < 0.1) throw new Error("SMTP 421: try again later");
      await job.log(`sent ${job.name}`);
      return { delivered: true };
    },
    { connection, concurrency: 5 },
  );
  const reports = new Worker(
    "reports",
    async (job) => {
      for (let p = 0; p <= 100; p += 20) {
        await job.updateProgress(p);
        await new Promise((r) => setTimeout(r, 200));
      }
      return { rows: 1234 };
    },
    { connection, concurrency: 1 },
  );
  return [emails, reports];
}
