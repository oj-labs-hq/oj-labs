import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Command, InvalidArgumentError, Option } from "commander";
import {
  ExitCode,
  OJError,
  colors,
  createSpinner,
  errorMessage,
  table,
  wrap,
} from "@oj-labs/shared";
import pkg from "../../package.json";
import { connect } from "../adapters/index.js";
import {
  analyzeMigrations,
  analyzeSql,
  parseMigration,
  settingFor,
  statusFor,
  summarize,
} from "../core/analyzer.js";
import { runCheck } from "../core/check.js";
import {
  CONFIG_FILES,
  defaultConfigFile,
  findConfigFile,
  loadConfig,
  resolveEnvironment,
} from "../core/config.js";
import { discoverMigrations, readMigrationFile } from "../core/discovery.js";
import { compareSchemas, formatSchemaDiff } from "../core/diff.js";
import type { AnalysisResult, Dialect, Severity } from "../core/types.js";
import {
  formatGithub,
  formatJson,
  formatMarkdown,
  formatPretty,
  formatSarif,
  type ReportFormat,
} from "../reporters/index.js";
import { builtinRules, crossFileRules } from "../rules/builtin.js";

const SEVERITIES = ["critical", "error", "warning", "info"] as const;
const DIALECTS = ["postgres", "mysql", "sqlite"] as const;

function severityArg(value: string): Severity {
  if (!SEVERITIES.includes(value as Severity))
    throw new InvalidArgumentError(`Expected one of ${SEVERITIES.join(", ")}.`);
  return value as Severity;
}

interface GlobalOpts {
  color?: boolean;
  quiet?: boolean;
  verbose?: boolean;
  cwd?: string;
}

const program = new Command();
program
  .name("migrateguard")
  .description("Catch dangerous database migrations before they reach production.")
  .version(pkg.version, "-v, --version")
  .option("-C, --cwd <dir>", "project directory", process.cwd())
  .option("--no-color", "disable coloured output")
  .option("-q, --quiet", "only print the result line and errors")
  .option("--verbose", "show explanations, impact and informational findings")
  .showHelpAfterError("(run with --help for usage)")
  .addHelpText(
    "after",
    `
Exit codes:
  0  no findings at or above the failure threshold
  1  findings at or above the threshold (--fail-on / failOn)
  2  invalid usage or configuration
  3  unexpected error (I/O, database connection)

MigrateGuard never executes migrations and only opens read-only database sessions.
Docs: https://github.com/oj-labs-hq/oj-labs/tree/main/packages/migrateguard`,
  );

const globals = (): GlobalOpts & { cwd: string } => {
  const o = program.opts<GlobalOpts>();
  return { ...o, cwd: resolve(o.cwd ?? process.cwd()) };
};

function useColor(ci = false): boolean | undefined {
  const g = globals();
  if (ci || g.color === false) return false;
  return undefined; // auto-detect
}

function emit(text: string, output?: string) {
  if (output) {
    const path = resolve(globals().cwd, output);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${text}\n`);
    process.stderr.write(`Report written to ${output}\n`);
  } else {
    process.stdout.write(`${text}\n`);
  }
}

function render(result: AnalysisResult, format: ReportFormat, ci: boolean): string {
  const g = globals();
  switch (format) {
    case "json":
      return formatJson(result);
    case "markdown":
      return formatMarkdown(result);
    case "sarif":
      return formatSarif(result, pkg.version);
    case "github":
      return formatGithub(result);
    default: {
      const text = formatPretty(result, {
        color: useColor(ci),
        verbose: g.verbose,
        width: process.stdout.columns,
      });
      return g.quiet ? text.split("\n").slice(-1).join("\n") : text;
    }
  }
}

program
  .command("init")
  .description("create a migrateguard.config.json for this project")
  .addOption(new Option("-d, --dialect <dialect>", "database engine").choices(DIALECTS))
  .option("-m, --migrations <glob...>", "glob(s) matching migration files")
  .option("--github-action", "also create .github/workflows/migrateguard.yml")
  .option("-f, --force", "overwrite existing files")
  .action(
    (opts: {
      dialect?: Dialect;
      migrations?: string[];
      githubAction?: boolean;
      force?: boolean;
    }) => {
      const { cwd } = globals();
      const c = colors(useColor());
      const existing = findConfigFile(cwd);
      if (existing && !opts.force) {
        throw new OJError("MG_CONFIG_EXISTS", `A config file already exists: ${existing}`, {
          hint: "Use --force to overwrite it.",
        });
      }
      const detected = detectProject(cwd);
      const dialect = opts.dialect ?? detected.dialect ?? "postgres";
      const migrations = opts.migrations ?? detected.migrations;
      const path = join(cwd, CONFIG_FILES[0]!);
      writeFileSync(path, `${JSON.stringify(defaultConfigFile(dialect, migrations), null, 2)}\n`);
      console.log(
        `${c.green("✔")} Created ${CONFIG_FILES[0]} ${c.dim(`(dialect: ${dialect}${detected.dialect && !opts.dialect ? ", detected" : ""})`)}`,
      );
      console.log(c.dim(`  migrations: ${migrations.join(", ")}`));
      if (opts.githubAction) {
        const wf = join(cwd, ".github", "workflows", "migrateguard.yml");
        if (existsSync(wf) && !opts.force) {
          console.log(`${c.yellow("▲")} ${wf} exists; skipped (use --force to overwrite).`);
        } else {
          mkdirSync(dirname(wf), { recursive: true });
          writeFileSync(wf, GITHUB_WORKFLOW);
          console.log(`${c.green("✔")} Created .github/workflows/migrateguard.yml`);
        }
      }
      console.log(`\nNext: ${c.bold("npx @oj-labs/migrateguard check")}`);
    },
  );

program
  .command("check")
  .description("analyse migrations and exit non-zero when findings reach the threshold")
  .argument("[files...]", "only analyse these files (others are replayed for schema context)")
  .option("-e, --environment <name>", "apply an environments.<name> config block")
  .option(
    "--ci",
    "CI mode: no colour or spinner; GitHub annotations when running in GitHub Actions",
  )
  .addOption(
    new Option("-f, --format <format>", "output format")
      .choices(["pretty", "json", "markdown", "sarif", "github"])
      .default("pretty"),
  )
  .option("--fail-on <severity>", "minimum severity that fails the check", severityArg)
  .option("--since <ref>", "only analyse migrations changed since a git ref (e.g. origin/main)")
  .option("-c, --config <path>", "path to config file")
  .option("--database", "require a database connection for schema context")
  .option("--no-database", "never connect to a database")
  .option("-o, --output <file>", "write the report to a file instead of stdout")
  .action(async (files: string[], opts: CheckCliOpts) => {
    const { cwd, quiet } = globals();
    const spinner = createSpinner({
      enabled: !opts.ci && !quiet && opts.format === "pretty" && !opts.output,
    });
    let result: AnalysisResult;
    try {
      const out = await runCheck({
        cwd,
        configPath: opts.config,
        environment: opts.environment,
        files,
        since: opts.since,
        failOn: opts.failOn,
        database:
          opts.database === true ? "required" : opts.database === false ? "never" : undefined,
        onProgress: (m) => spinner.update(m),
      });
      result = out.result;
    } finally {
      spinner.stop();
    }
    if (opts.ci && process.env.GITHUB_ACTIONS === "true" && opts.format === "pretty") {
      const annotations = formatGithub(result);
      if (annotations) process.stdout.write(`${annotations}\n`);
    }
    emit(render(result, opts.format, Boolean(opts.ci)), opts.output);
    process.exitCode = result.status === "fail" ? ExitCode.Findings : ExitCode.Success;
  });

interface CheckCliOpts {
  environment?: string;
  ci?: boolean;
  format: ReportFormat;
  failOn?: Severity;
  since?: string;
  config?: string;
  database?: boolean;
  output?: string;
}

program
  .command("inspect")
  .description(
    "analyse a single SQL file in isolation (all referenced tables are assumed to exist)",
  )
  .argument("<file>", "SQL file to inspect")
  .addOption(
    new Option("-d, --dialect <dialect>", "database engine (default: from config)").choices(
      DIALECTS,
    ),
  )
  .addOption(
    new Option("-f, --format <format>", "output format")
      .choices(["pretty", "json", "markdown", "sarif"])
      .default("pretty"),
  )
  .option("--ast", "print the parsed statements instead of findings")
  .action(
    async (file: string, opts: { dialect?: Dialect; format: ReportFormat; ast?: boolean }) => {
      const { cwd } = globals();
      const { config } = loadConfig(cwd);
      const dialect = opts.dialect ?? config.dialect;
      const migration = await readMigrationFile(cwd, file);
      if (opts.ast) {
        const parsed = parseMigration(migration, dialect);
        emit(
          JSON.stringify(
            { statements: parsed.statements.map((s) => s.ast), syntaxErrors: parsed.syntaxErrors },
            null,
            2,
          ),
        );
        return;
      }
      const started = performance.now();
      const findings = await analyzeSql(migration.content, {
        dialect,
        path: migration.path,
        ruleSettings: config.rules,
      });
      const result: AnalysisResult = {
        status: statusFor(findings, config.failOn),
        failOn: config.failOn,
        dialect,
        migrationsAnalyzed: [migration.path],
        migrationsSkipped: [],
        findings,
        summary: summarize(findings),
        durationMs: performance.now() - started,
      };
      emit(render(result, opts.format, false));
      process.exitCode = result.status === "fail" ? ExitCode.Findings : ExitCode.Success;
    },
  );

program
  .command("report")
  .description("write a full report (markdown by default) without failing the build")
  .option("-e, --environment <name>", "apply an environments.<name> config block")
  .addOption(
    new Option("-f, --format <format>", "report format")
      .choices(["markdown", "json", "sarif", "pretty"])
      .default("markdown"),
  )
  .option("-o, --output <file>", "write to a file", undefined)
  .option("--no-database", "never connect to a database")
  .option("--strict", "exit 1 when the result is FAILED")
  .action(
    async (opts: {
      environment?: string;
      format: ReportFormat;
      output?: string;
      database?: boolean;
      strict?: boolean;
    }) => {
      const { cwd } = globals();
      const { result } = await runCheck({
        cwd,
        environment: opts.environment,
        database: opts.database === false ? "never" : undefined,
      });
      emit(render(result, opts.format, true), opts.output);
      if (opts.strict && result.status === "fail") process.exitCode = ExitCode.Findings;
    },
  );

program
  .command("config")
  .description("validate and print the effective configuration")
  .option("-e, --environment <name>", "show the configuration for an environment")
  .option("-c, --config <path>", "path to config file")
  .action((opts: { environment?: string; config?: string }) => {
    const { cwd } = globals();
    const { config, path } = loadConfig(cwd, opts.config);
    const effective = resolveEnvironment(config, opts.environment);
    process.stderr.write(
      `${path ? `Config: ${path}` : "No config file found; using defaults."}${opts.environment ? ` (environment: ${opts.environment})` : ""}\n`,
    );
    const rules = [...builtinRules, ...crossFileRules].map((r) => ({
      id: r.id,
      name: r.name,
      setting: settingFor(r, effective.rules) ?? `${r.severity} (default)`,
    }));
    emit(JSON.stringify({ ...effective, effectiveRules: rules }, null, 2));
  });

program
  .command("rules")
  .description("list built-in rules, or show one rule in detail")
  .argument("[id]", "rule id or name, e.g. MG001 or drop-column")
  .action((id?: string) => {
    const c = colors(useColor());
    const all = [...builtinRules, ...crossFileRules];
    if (id) {
      const r = all.find((x) => x.id.toLowerCase() === id.toLowerCase() || x.name === id);
      if (!r)
        throw new OJError("MG_UNKNOWN_RULE", `Unknown rule "${id}".`, {
          hint: "Run `migrateguard rules` to list rules.",
        });
      const w = Math.min(process.stdout.columns ?? 100, 100);
      console.log(`${c.bold(r.id)} ${c.dim(r.name)}\n${r.title}\n`);
      console.log(
        `${c.dim("Severity:")} ${r.severity}   ${c.dim("Confidence:")} ${r.confidence}${"dialects" in r && r.dialects ? `   ${c.dim("Dialects:")} ${r.dialects.join(", ")}` : ""}\n`,
      );
      console.log(`${c.bold("Why")}\n${wrap(r.explanation, w)}\n`);
      console.log(`${c.bold("Impact")}\n${wrap(r.impact, w)}\n`);
      console.log(`${c.bold("Fix")}\n${wrap(r.remediation, w)}`);
      return;
    }
    const rows = all
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => [
        c.bold(r.id),
        r.severity,
        r.confidence === "heuristic" ? c.dim("heuristic") : "confirmed",
        r.title,
      ]);
    console.log(
      table([[c.dim("ID"), c.dim("SEVERITY"), c.dim("CONFIDENCE"), c.dim("TITLE")], ...rows]),
    );
  });

program
  .command("history")
  .description("compare migration files with the database's migration history (read-only)")
  .option("-e, --environment <name>", "apply an environments.<name> config block")
  .action(async (opts: { environment?: string }) => {
    const { cwd } = globals();
    const c = colors(useColor());
    const config = resolveEnvironment(loadConfig(cwd).config, opts.environment);
    const adapter = await connectFromConfig(
      config.database?.urlEnv ?? "DATABASE_URL",
      config.dialect,
    );
    try {
      const history = await adapter.migrationHistory(config.database?.historyTable);
      const files = await discoverMigrations({
        cwd,
        patterns: config.migrations,
        ignore: config.ignore,
        includeDown: config.includeDown,
      });
      if (!history) {
        console.log(`${c.yellow("▲")} No known migration history table found.`);
        console.log(
          c.dim("  Set database.historyTable in the config if your tool uses a custom table."),
        );
        return;
      }
      const { isApplied } = await import("../core/analyzer.js");
      console.log(
        `${c.bold("Migration history")} ${c.dim(`${history.tool} · ${history.table}`)}\n`,
      );
      const rows = files.map((f) => [
        isApplied(f, history) ? c.green("applied") : c.yellow("pending"),
        f.version,
        f.path,
      ]);
      console.log(table(rows));
      const pending = rows.filter((r) => r[0]!.includes("pending")).length;
      console.log(`\n${files.length - pending} applied · ${pending} pending`);
    } finally {
      await adapter.close();
    }
  });

program
  .command("diff")
  .description("compare the schema produced by your migrations with the live database (read-only)")
  .option("-e, --environment <name>", "apply an environments.<name> config block")
  .option("--json", "machine-readable output")
  .action(async (opts: { environment?: string; json?: boolean }) => {
    const { cwd } = globals();
    const config = resolveEnvironment(loadConfig(cwd).config, opts.environment);
    const adapter = await connectFromConfig(
      config.database?.urlEnv ?? "DATABASE_URL",
      config.dialect,
    );
    try {
      const live = await adapter.inspectSchema();
      const files = await discoverMigrations({
        cwd,
        patterns: config.migrations,
        ignore: config.ignore,
        includeDown: config.includeDown,
      });
      const { finalSchema } = await analyzeMigrations({
        dialect: config.dialect,
        migrations: files,
        rules: [],
        assumeExistingTables: config.assumeExistingTables,
      });
      const diff = compareSchemas(finalSchema, live, { ignoreTables: knownHistoryTables() });
      emit(opts.json ? JSON.stringify(diff, null, 2) : formatSchemaDiff(diff, colors(useColor())));
      if (diff.differences.length > 0) process.exitCode = ExitCode.Findings;
    } finally {
      await adapter.close();
    }
  });

function knownHistoryTables(): string[] {
  return [
    "_prisma_migrations",
    "knex_migrations",
    "knex_migrations_lock",
    "flyway_schema_history",
    "schema_migrations",
    "sequelizemeta",
    "migrations",
    "goose_db_version",
    "kysely_migration",
    "kysely_migration_lock",
    "__drizzle_migrations",
  ];
}

async function connectFromConfig(urlEnv: string, dialect: Dialect) {
  const url = process.env[urlEnv];
  if (!url) {
    throw new OJError("MG_DB_URL_MISSING", `Environment variable ${urlEnv} is not set.`, {
      hint: `Export ${urlEnv} with a connection URL (a read-only database user is recommended).`,
    });
  }
  return connect(url, dialect);
}

function detectProject(cwd: string): { dialect?: Dialect; migrations: string[] } {
  const candidates: Array<[string, string]> = [
    ["prisma/migrations", "prisma/migrations/**/migration.sql"],
    ["supabase/migrations", "supabase/migrations/*.sql"],
    ["db/migrations", "db/migrations/**/*.sql"],
    ["migrations", "migrations/**/*.sql"],
    ["drizzle", "drizzle/*.sql"],
    ["database/migrations", "database/migrations/**/*.sql"],
  ];
  const migrations = candidates
    .filter(([dir]) => existsSync(join(cwd, dir)))
    .map(([, glob]) => glob);
  let dialect: Dialect | undefined;
  const prismaSchema = join(cwd, "prisma", "schema.prisma");
  if (existsSync(prismaSchema)) {
    const provider = /provider\s*=\s*"(postgresql|mysql|sqlite)"/.exec(
      readFileSync(prismaSchema, "utf8"),
    )?.[1];
    if (provider) dialect = provider === "postgresql" ? "postgres" : (provider as Dialect);
  }
  if (!dialect && existsSync(join(cwd, "supabase"))) dialect = "postgres";
  if (!dialect && existsSync(join(cwd, "package.json"))) {
    try {
      const p = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as Record<
        string,
        Record<string, string> | undefined
      >;
      const deps = { ...p.dependencies, ...p.devDependencies };
      if (deps.pg || deps.postgres || deps["@neondatabase/serverless"]) dialect = "postgres";
      else if (deps.mysql2 || deps.mysql) dialect = "mysql";
      else if (deps["better-sqlite3"] || deps.sqlite3 || deps["@libsql/client"]) dialect = "sqlite";
    } catch {
      // unreadable package.json: fall back to defaults
    }
  }
  return { dialect, migrations: migrations.length ? migrations : ["migrations/**/*.sql"] };
}

const GITHUB_WORKFLOW = `name: Migration safety

on:
  pull_request:
    paths:
      - "**/*.sql"
      - "migrateguard.config.json"

permissions:
  contents: read

jobs:
  migrateguard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Check database migrations
        run: npx --yes @oj-labs/migrateguard check --ci --since origin/\${{ github.base_ref }}
`;

async function main() {
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    const c = colors(useColor());
    if (err instanceof OJError) {
      process.stderr.write(`${c.red("✖")} ${err.message} ${c.dim(`[${err.code}]`)}\n`);
      if (err.hint) process.stderr.write(`  ${c.dim(err.hint)}\n`);
      process.exitCode =
        /CONFIG|UNKNOWN|INVALID|EXISTS|MISSING_URL|URL_MISSING|NOT_FOUND|MISMATCH/.test(err.code)
          ? ExitCode.Usage
          : ExitCode.Internal;
    } else if ((err as { code?: string })?.code?.startsWith?.("commander.")) {
      process.exitCode = ExitCode.Usage;
    } else {
      process.stderr.write(`${c.red("✖")} Unexpected error: ${errorMessage(err)}\n`);
      if (process.env.DEBUG) process.stderr.write(`${(err as Error).stack}\n`);
      process.exitCode = ExitCode.Internal;
    }
  }
}

program.exitOverride((err) => {
  // Help and version requests are not failures.
  if (err.code === "commander.helpDisplayed" || err.code === "commander.version") process.exit(0);
  throw err;
});

void main();
