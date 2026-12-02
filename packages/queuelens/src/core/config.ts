import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OJError } from "@oj-labs/shared";
import { z } from "zod";

const envName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/i, "must be an environment variable name");

const appSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}$/i),
    /** Environment variable holding the Redis URL (never the URL itself). */
    redisUrlEnv: envName.default("REDIS_URL"),
    prefix: z.string().default("bull"),
    /** Explicit queues; discovered automatically when omitted. */
    queues: z.array(z.string()).optional(),
  })
  .strict();

export const configSchema = z
  .object({
    $schema: z.string().optional(),
    port: z.number().int().min(0).max(65535).default(9300),
    /** Loopback by default. Bind to 0.0.0.0 only behind a proxy or inside a container network. */
    host: z.string().default("127.0.0.1"),
    /** Additional Host header values to accept, e.g. "queuelens.internal:443" behind a reverse proxy. */
    allowedHosts: z.array(z.string()).default([]),
    apps: z
      .array(appSchema)
      .min(1)
      .prefault([{ name: "default" }]),
    /** keys: structure only (default) · redacted: values with sensitive keys masked · full: raw payloads. */
    payloads: z.enum(["keys", "redacted", "full"]).default("keys"),
    redactKeys: z.array(z.string()).default([]),
    pollIntervalSeconds: z.number().min(1).max(300).default(5),
    retention: z
      .object({
        metricsHours: z
          .number()
          .min(1)
          .max(24 * 90)
          .default(24 * 7),
      })
      .strict()
      .prefault({}),
    auth: z
      .object({
        /** Read-only token (env var). */
        viewerTokenEnv: envName.default("QUEUELENS_VIEWER_TOKEN"),
        /** Admin token for retry/remove/pause (env var). A random one is generated per run if unset. */
        adminTokenEnv: envName.default("QUEUELENS_ADMIN_TOKEN"),
      })
      .strict()
      .prefault({}),
    /** PostgreSQL URL env var for persistent metrics. In-memory when unset. */
    metricsDatabaseUrlEnv: envName.optional(),
    alerts: z
      .object({
        webhookUrlEnv: envName.optional(),
        rules: z
          .array(
            z
              .object({
                name: z.string(),
                app: z.string().optional(),
                queue: z.string().optional(),
                metric: z.enum([
                  "failed_count",
                  "failure_rate",
                  "waiting",
                  "no_workers",
                  "backend_down",
                ]),
                threshold: z.number().default(0),
                windowMinutes: z.number().int().min(1).default(5),
                cooldownMinutes: z.number().int().min(0).default(30),
              })
              .strict(),
          )
          .default([]),
      })
      .strict()
      .prefault({}),
  })
  .strict();

export type QueueLensConfig = z.infer<typeof configSchema>;
export type ConfigInput = z.input<typeof configSchema>;
export const CONFIG_FILE = "queuelens.config.json";

export function parseConfig(input: unknown): QueueLensConfig {
  const r = configSchema.safeParse(input);
  if (!r.success) {
    throw new OJError(
      "QL_CONFIG_INVALID",
      `Invalid QueueLens configuration:\n${r.error.issues.map((i) => `  • ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n")}`,
    );
  }
  const names = new Set<string>();
  for (const a of r.data.apps) {
    if (names.has(a.name))
      throw new OJError("QL_CONFIG_INVALID", `Duplicate app name "${a.name}".`);
    names.add(a.name);
  }
  return r.data;
}

export function loadConfig(
  cwd: string,
  explicit?: string,
): { config: QueueLensConfig; path?: string } {
  const path = join(cwd, explicit ?? CONFIG_FILE);
  if (!existsSync(path)) {
    if (explicit) throw new OJError("QL_CONFIG_NOT_FOUND", `Config file not found: ${explicit}`);
    return { config: parseConfig({}) };
  }
  try {
    return { config: parseConfig(JSON.parse(readFileSync(path, "utf8"))), path };
  } catch (err) {
    if (err instanceof OJError) throw err;
    throw new OJError("QL_CONFIG_INVALID", `Could not parse ${path}: ${(err as Error).message}`);
  }
}
