import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OJError } from "@oj-labs/shared";
import { z } from "zod";
import { PROVIDERS } from "../signatures.js";

const endpointSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}$/i, "letters, digits, - and _ only"),
    /** URL path prefix that routes to this endpoint, e.g. /webhooks/stripe. */
    path: z.string().startsWith("/"),
    /** Forward each request to this URL and return its response to the sender. */
    forward: z.string().url().optional(),
    /** Mock response used when not forwarding. */
    response: z
      .object({
        status: z.number().int().min(100).max(599).default(200),
        headers: z.record(z.string(), z.string()).default({ "content-type": "application/json" }),
        body: z.string().default('{"received":true}'),
      })
      .prefault({}),
    /** Artificial latency before responding, in milliseconds. */
    delayMs: z.number().int().min(0).max(120_000).default(0),
    /** Simulate failures: respond with `status` for this fraction of requests (0–1). */
    simulateFailure: z
      .object({
        rate: z.number().min(0).max(1),
        status: z.number().int().min(400).max(599).default(500),
      })
      .optional(),
    signature: z
      .object({
        provider: z.enum(PROVIDERS as [string, ...string[]]),
        /** Environment variable holding the signing secret; secrets never go in config files. */
        secretEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/i),
        /** Reject requests with invalid signatures (401) instead of only recording the result. */
        enforce: z.boolean().default(false),
        toleranceSeconds: z.number().int().positive().optional(),
      })
      .optional(),
  })
  .strict();

export const configSchema = z
  .object({
    $schema: z.string().optional(),
    port: z.number().int().min(0).max(65535).default(8787),
    /** Capture listener address. Use 0.0.0.0 only when you deliberately expose it (e.g. to a tunnel). */
    host: z.string().default("127.0.0.1"),
    dashboard: z
      .object({
        enabled: z.boolean().default(true),
        port: z.number().int().min(0).max(65535).default(8788),
        /** The dashboard binds to loopback by default; it can replay and delete requests. */
        host: z.string().default("127.0.0.1"),
        /** Fixed access token (env var name). A random token is generated per run otherwise. */
        tokenEnv: z.string().optional(),
      })
      .strict()
      .prefault({}),
    endpoints: z
      .array(endpointSchema)
      .min(1)
      .prefault([{ name: "default", path: "/webhooks" }]),
    retention: z
      .object({
        maxRequests: z.number().int().min(1).max(100_000).default(1000),
        maxAgeHours: z.number().min(0).default(72),
      })
      .strict()
      .prefault({}),
    storage: z
      .object({ dir: z.string().default(".webhooklab"), persist: z.boolean().default(true) })
      .strict()
      .prefault({}),
    /** Maximum request body size captured, in bytes. Larger bodies get 413. */
    maxBodyBytes: z
      .number()
      .int()
      .positive()
      .max(100 * 1024 * 1024)
      .default(10 * 1024 * 1024),
  })
  .strict();

export type WebhookLabConfig = z.infer<typeof configSchema>;
export type EndpointConfig = z.infer<typeof endpointSchema>;
export type ConfigInput = z.input<typeof configSchema>;

export const CONFIG_FILE = "webhooklab.config.json";

export function parseConfig(input: unknown): WebhookLabConfig {
  const r = configSchema.safeParse(input);
  if (!r.success) {
    throw new OJError(
      "WL_CONFIG_INVALID",
      `Invalid WebhookLab configuration:\n${r.error.issues.map((i) => `  • ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n")}`,
    );
  }
  const paths = new Set<string>();
  for (const e of r.data.endpoints) {
    if (paths.has(e.path))
      throw new OJError("WL_CONFIG_INVALID", `Duplicate endpoint path ${e.path}.`);
    paths.add(e.path);
  }
  return r.data;
}

export function loadConfig(
  cwd: string,
  explicit?: string,
): { config: WebhookLabConfig; path?: string } {
  const path = join(cwd, explicit ?? CONFIG_FILE);
  if (!existsSync(path)) {
    if (explicit) throw new OJError("WL_CONFIG_NOT_FOUND", `Config file not found: ${explicit}`);
    return { config: parseConfig({}) };
  }
  try {
    return { config: parseConfig(JSON.parse(readFileSync(path, "utf8"))), path };
  } catch (err) {
    if (err instanceof OJError) throw err;
    throw new OJError("WL_CONFIG_INVALID", `Could not parse ${path}: ${(err as Error).message}`);
  }
}
