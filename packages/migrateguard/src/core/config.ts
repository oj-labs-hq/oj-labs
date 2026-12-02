import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { OJError } from "@oj-labs/shared";
import { z } from "zod";

const severity = z.enum(["critical", "error", "warning", "info"]);
const ruleSetting = z.union([severity, z.literal("off")]);

const databaseSchema = z
  .object({
    /**
     * Name of the environment variable holding the connection URL. The URL itself is never
     * stored in the config file so it cannot be committed by accident.
     */
    urlEnv: z
      .string()
      .regex(/^[A-Z_][A-Z0-9_]*$/i, "must be an environment variable name")
      .default("DATABASE_URL"),
    /** Migration history table; auto-detected when omitted. */
    historyTable: z.string().optional(),
    /** Connect even when the environment variable is not set (fail instead of skipping). */
    required: z.boolean().default(false),
  })
  .strict();

const overridable = {
  failOn: severity.optional(),
  rules: z.record(z.string(), ruleSetting).optional(),
  baseline: z.string().optional(),
  database: databaseSchema.partial().optional(),
};

export const configSchema = z
  .object({
    $schema: z.string().optional(),
    dialect: z.enum(["postgres", "mysql", "sqlite"]).default("postgres"),
    migrations: z
      .array(z.string())
      .min(1)
      .default([
        "migrations/**/*.sql",
        "db/migrations/**/*.sql",
        "prisma/migrations/**/migration.sql",
        "supabase/migrations/*.sql",
        "drizzle/*.sql",
      ]),
    ignore: z.array(z.string()).default([]),
    includeDown: z.boolean().default(false),
    failOn: severity.default("error"),
    rules: z.record(z.string(), ruleSetting).prefault({}),
    customRules: z.array(z.string()).default([]),
    /** Migrations whose version is <= baseline are replayed for schema state but not analysed. */
    baseline: z.string().optional(),
    /** Tables that exist outside migrations (created by extensions, other services, etc.). */
    assumeExistingTables: z.array(z.string()).default([]),
    /** With database statistics, tables below this row count skip lock-related warnings. */
    smallTableRows: z.number().int().nonnegative().default(10_000),
    database: databaseSchema.optional(),
    environments: z.record(z.string(), z.object(overridable).strict()).prefault({}),
  })
  .strict();

export type MigrateGuardConfig = z.infer<typeof configSchema>;
export type ConfigInput = z.input<typeof configSchema>;

export const CONFIG_FILES = ["migrateguard.config.json", ".migrateguardrc.json", ".migrateguardrc"];

export interface LoadedConfig {
  config: MigrateGuardConfig;
  /** Absolute path of the config file, or undefined when defaults are used. */
  path?: string;
}

export function findConfigFile(cwd: string): string | undefined {
  for (const name of CONFIG_FILES) {
    const p = join(cwd, name);
    if (existsSync(p)) return p;
  }
  return undefined;
}

export function parseConfig(input: unknown, source = "configuration"): MigrateGuardConfig {
  const result = configSchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  • ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new OJError("MG_CONFIG_INVALID", `Invalid ${source}:\n${issues}`, {
      hint: "Run `migrateguard config` to print the effective configuration, or see the configuration reference.",
    });
  }
  return result.data;
}

export function loadConfig(cwd: string, explicitPath?: string): LoadedConfig {
  const path = explicitPath ? resolve(cwd, explicitPath) : findConfigFile(cwd);
  if (!path) return { config: parseConfig({}) };
  if (!existsSync(path)) {
    throw new OJError("MG_CONFIG_NOT_FOUND", `Config file not found: ${path}`, {
      hint: "Run `migrateguard init` to create one.",
    });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new OJError("MG_CONFIG_INVALID", `Could not parse ${path}: ${(err as Error).message}`);
  }
  return { config: parseConfig(raw, path), path };
}

/** Applies an `environments.<name>` block on top of the base config. */
export function resolveEnvironment(
  config: MigrateGuardConfig,
  environment?: string,
): MigrateGuardConfig {
  if (!environment) return config;
  const env = config.environments[environment];
  if (!env) {
    const known = Object.keys(config.environments);
    throw new OJError("MG_UNKNOWN_ENVIRONMENT", `Unknown environment "${environment}".`, {
      hint: known.length
        ? `Configured environments: ${known.join(", ")}.`
        : "Add an `environments` block to your config.",
    });
  }
  return {
    ...config,
    failOn: env.failOn ?? config.failOn,
    rules: { ...config.rules, ...(env.rules ?? {}) },
    baseline: env.baseline ?? config.baseline,
    database:
      env.database || config.database
        ? databaseSchema.parse({ ...(config.database ?? {}), ...(env.database ?? {}) })
        : undefined,
  };
}

export function defaultConfigFile(
  dialect: MigrateGuardConfig["dialect"],
  migrations: string[],
): ConfigInput {
  return {
    dialect,
    migrations,
    failOn: "error",
    rules: {},
    environments: {
      production: {
        failOn: "warning",
        database: { urlEnv: "DATABASE_URL" },
      },
    },
  };
}
