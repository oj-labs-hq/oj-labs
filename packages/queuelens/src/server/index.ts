import { OJError } from "@oj-labs/shared";
import pkg from "../../package.json";
import { BullMQAdapter } from "../adapters/bullmq.js";
import { MemoryQueueAdapter } from "../adapters/memory.js";
import type { QueueLensConfig } from "../core/config.js";
import { PostgresMetricsStore, type MetricsStore, type SqlClient } from "../core/metrics.js";
import { startDemoWorkload } from "./demo.js";
import { generateToken, startHttp, type RunningServer } from "./http.js";
import { QueueLensService, type AppRuntime } from "./service.js";

export interface StartQueueLensOptions {
  config: QueueLensConfig;
  env?: NodeJS.ProcessEnv;
  /** Run against the in-memory demo queue with a synthetic workload instead of Redis. */
  demo?: boolean;
  /** Provide adapters directly (tests, embedding). Overrides config.apps. */
  apps?: AppRuntime[];
  metrics?: MetricsStore;
  fetch?: typeof fetch;
}

export interface QueueLens {
  url: string;
  loginUrl: string;
  adminToken: string;
  service: QueueLensService;
  http: RunningServer;
  mode: "demo" | "live";
  close(): Promise<void>;
}

async function metricsFromEnv(
  config: QueueLensConfig,
  env: NodeJS.ProcessEnv,
): Promise<MetricsStore | undefined> {
  if (!config.metricsDatabaseUrlEnv) return undefined;
  const url = env[config.metricsDatabaseUrlEnv];
  if (!url)
    throw new OJError("QL_METRICS_DB_MISSING", `${config.metricsDatabaseUrlEnv} is not set.`);
  let pg: typeof import("pg");
  try {
    pg = await import("pg");
  } catch {
    throw new OJError("QL_DRIVER_MISSING", "Persistent metrics require the `pg` package.", {
      hint: "npm install pg",
    });
  }
  const Pool = pg.default?.Pool ?? pg.Pool;
  const store = new PostgresMetricsStore(
    new Pool({ connectionString: url, max: 4 }) as unknown as SqlClient,
  );
  await store.migrate();
  return store;
}

/** Boots adapters, the collection loop and the HTTP server from a validated config. */
export async function startQueueLens(options: StartQueueLensOptions): Promise<QueueLens> {
  const { config } = options;
  const env = options.env ?? process.env;
  const stops: Array<() => void> = [];
  let apps = options.apps;
  if (!apps && options.demo) {
    const adapter = new MemoryQueueAdapter({ visibility: config.payloads });
    stops.push(startDemoWorkload(adapter));
    apps = [{ name: "demo", adapter }];
  }
  if (!apps) {
    apps = [];
    for (const app of config.apps) {
      const url = env[app.redisUrlEnv];
      if (!url) {
        throw new OJError(
          "QL_REDIS_URL_MISSING",
          `${app.redisUrlEnv} is not set for app "${app.name}".`,
          {
            hint: "Pass --redis redis://localhost:6379, set the variable, or try --demo to explore without Redis.",
          },
        );
      }
      apps.push({
        name: app.name,
        adapter: await BullMQAdapter.connect({
          url,
          prefix: app.prefix,
          queues: app.queues,
          visibility: config.payloads,
          redactKeys: config.redactKeys,
        }),
        queues: app.queues,
      });
    }
  }
  const service = new QueueLensService({
    apps,
    metrics: options.metrics ?? (await metricsFromEnv(config, env)),
    pollIntervalMs: config.pollIntervalSeconds * 1000,
    metricsRetentionHours: config.retention.metricsHours,
    alertRules: config.alerts.rules,
    alertWebhookUrl: config.alerts.webhookUrlEnv ? env[config.alerts.webhookUrlEnv] : undefined,
    fetch: options.fetch,
  });
  await service.start();
  const adminToken = env[config.auth.adminTokenEnv] || generateToken();
  const viewerToken = env[config.auth.viewerTokenEnv] || undefined;
  const mode = options.demo ? "demo" : "live";
  const http = await startHttp({
    service,
    port: config.port,
    host: config.host,
    adminToken,
    viewerToken,
    version: pkg.version,
    allowedHosts: config.allowedHosts,
    mode,
    payloads: config.payloads,
  });
  return {
    url: http.url,
    loginUrl: `${http.url}?token=${encodeURIComponent(adminToken)}`,
    adminToken,
    service,
    http,
    mode,
    close: async () => {
      stops.forEach((s) => s());
      await http.close();
      await service.close();
    },
  };
}
