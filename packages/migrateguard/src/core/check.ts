import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { OJError } from "@oj-labs/shared";
import { connect } from "../adapters/index.js";
import type { DatabaseAdapter } from "../adapters/types.js";
import { builtinRules } from "../rules/builtin.js";
import { analyzeMigrations, statusFor, summarize } from "./analyzer.js";
import { loadConfig, resolveEnvironment, type MigrateGuardConfig } from "./config.js";
import { loadCustomRules } from "./custom-rules.js";
import { compareVersions, discoverMigrations } from "./discovery.js";
import type { AnalysisResult, MigrationFile, Severity } from "./types.js";

export interface CheckOptions {
  cwd: string;
  configPath?: string;
  environment?: string;
  /** Only analyse these files (paths relative to cwd); the rest are replayed for context. */
  files?: string[];
  /** Only analyse migrations changed since this git ref (e.g. origin/main). */
  since?: string;
  /** Override the failure threshold. */
  failOn?: Severity;
  /** Connect to the database configured for the environment. Default: only if the env var is set. */
  database?: "auto" | "never" | "required";
  /** Inject an adapter (tests, programmatic use). Takes precedence over configuration. */
  adapter?: DatabaseAdapter;
  env?: NodeJS.ProcessEnv;
  onProgress?: (message: string) => void;
}

export interface CheckOutput {
  result: AnalysisResult;
  config: MigrateGuardConfig;
  configPath?: string;
  migrations: MigrationFile[];
}

const toPosix = (p: string) => p.split("\\").join("/");

export function changedFilesSince(ref: string, cwd: string): Set<string> {
  if (!/^[\w./@^~-]+$/.test(ref)) throw new OJError("MG_INVALID_REF", `Invalid git ref "${ref}".`);
  try {
    // execFile (no shell) with a validated ref: safe on every platform.
    const out = execFileSync(
      "git",
      ["diff", "--name-only", "--diff-filter=ACMR", `${ref}...HEAD`],
      { cwd, encoding: "utf8" },
    );
    const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], {
      cwd,
      encoding: "utf8",
    });
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
    }).trim();
    const files = new Set<string>();
    for (const line of [...out.split("\n"), ...untracked.split("\n")]) {
      if (!line.trim()) continue;
      const abs =
        line.startsWith("/") || /^[A-Za-z]:/.test(line) ? line : resolve(root, line.trim());
      files.add(toPosix(abs).toLowerCase());
    }
    return files;
  } catch (err) {
    throw new OJError(
      "MG_GIT_FAILED",
      `Could not list changes since ${ref}: ${(err as Error).message.split("\n")[0]}`,
      {
        hint: "Make sure the ref exists locally (in CI, fetch with depth 0 or fetch the base branch).",
      },
    );
  }
}

export async function runCheck(options: CheckOptions): Promise<CheckOutput> {
  const started = performance.now();
  const env = options.env ?? process.env;
  const progress = options.onProgress ?? (() => {});
  const { config: base, path: configPath } = loadConfig(options.cwd, options.configPath);
  const config = resolveEnvironment(base, options.environment);
  const failOn = options.failOn ?? config.failOn;

  progress("Discovering migrations");
  const migrations = await discoverMigrations({
    cwd: options.cwd,
    patterns: config.migrations,
    ignore: config.ignore,
    includeDown: config.includeDown,
  });

  const customRules = await loadCustomRules(config.customRules, options.cwd);
  const rules = [...builtinRules, ...customRules];

  let adapter = options.adapter;
  let ownsAdapter = false;
  const mode = options.database ?? (config.database?.required ? "required" : "auto");
  if (!adapter && mode !== "never") {
    const urlEnv = config.database?.urlEnv ?? "DATABASE_URL";
    const url = env[urlEnv];
    if (url) {
      progress(`Connecting to database (${urlEnv})`);
      adapter = await connect(url, config.dialect);
      ownsAdapter = true;
    } else if (mode === "required") {
      throw new OJError("MG_DB_URL_MISSING", `Environment variable ${urlEnv} is not set.`, {
        hint: `Set ${urlEnv} to a read-only connection URL, or run without --database.`,
      });
    }
  }

  try {
    let databaseSchema, history, serverVersion: { raw: string; major: number } | undefined;
    if (adapter) {
      progress("Inspecting schema (read-only)");
      serverVersion = await adapter.serverVersion();
      databaseSchema = await adapter.inspectSchema();
      history = await adapter.migrationHistory(config.database?.historyTable);
    }

    const only = options.files?.length
      ? new Set(options.files.map((f) => toPosix(resolve(options.cwd, f)).toLowerCase()))
      : undefined;
    const changed = options.since ? changedFilesSince(options.since, options.cwd) : undefined;
    const analyze = (file: MigrationFile) => {
      if (config.baseline && compareVersions(file.version, config.baseline) <= 0) return false;
      const key = toPosix(file.absolutePath).toLowerCase();
      if (only && !only.has(key)) return false;
      if (changed && !changed.has(key)) return false;
      return true;
    };

    progress(`Analysing ${migrations.length} migration(s)`);
    const output = await analyzeMigrations({
      dialect: config.dialect,
      migrations,
      rules,
      ruleSettings: config.rules,
      analyze,
      databaseSchema,
      history,
      assumeExistingTables: config.assumeExistingTables,
      smallTableRows: config.smallTableRows,
      serverVersion: serverVersion?.major,
    });

    return {
      config,
      configPath,
      migrations,
      result: {
        status: statusFor(output.findings, failOn),
        failOn,
        dialect: config.dialect,
        migrationsAnalyzed: output.analyzed,
        migrationsSkipped: output.skipped,
        findings: output.findings,
        summary: summarize(output.findings),
        database: adapter
          ? {
              connected: true,
              serverVersion: serverVersion?.raw,
              appliedMigrations: history?.applied.length,
              historyTable: history?.table,
            }
          : undefined,
        durationMs: performance.now() - started,
      },
    };
  } finally {
    if (ownsAdapter) await adapter?.close().catch(() => {});
  }
}
