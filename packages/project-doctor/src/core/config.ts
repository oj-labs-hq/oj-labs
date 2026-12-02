import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OJError } from "@oj-labs/shared";
import { z } from "zod";

const severity = z.enum(["error", "warning", "info"]);

export const configSchema = z
  .object({
    $schema: z.string().optional(),
    /** Glob patterns (relative, forward slashes) excluded from scanning. */
    ignore: z.array(z.string()).default([]),
    /** Override severities or turn rules off: { "PD-STR-002": "off" }. */
    rules: z.record(z.string(), z.union([severity, z.literal("off")])).prefault({}),
    /** Analyzer ids to skip entirely, e.g. ["docker"]. */
    disable: z.array(z.string()).default([]),
    /** JavaScript modules exporting additional analyzers. */
    plugins: z.array(z.string()).default([]),
    /** Exit non-zero when any diagnostic at or above this severity exists. */
    failOn: severity.default("error"),
    /** Exit non-zero when the health score is below this value. */
    minScore: z.number().min(0).max(100).optional(),
  })
  .strict();

export type DoctorConfig = z.infer<typeof configSchema>;

export const CONFIG_FILE = ".project-doctor.json";

export function loadConfig(
  root: string,
  explicit?: string,
): { config: DoctorConfig; path?: string } {
  const path = explicit ? join(root, explicit) : join(root, CONFIG_FILE);
  if (!existsSync(path)) {
    if (explicit) throw new OJError("PD_CONFIG_NOT_FOUND", `Config file not found: ${explicit}`);
    return { config: configSchema.parse({}) };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new OJError("PD_CONFIG_INVALID", `Could not parse ${path}: ${(err as Error).message}`);
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  • ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new OJError("PD_CONFIG_INVALID", `Invalid ${CONFIG_FILE}:\n${issues}`);
  }
  return { config: parsed.data, path };
}
