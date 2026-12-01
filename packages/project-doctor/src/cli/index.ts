import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command, InvalidArgumentError, Option } from "commander";
import { ExitCode, OJError, colors, createSpinner, errorMessage, table } from "@oj-labs/shared";
import pkg from "../../package.json";
import { CONFIG_FILE, loadConfig } from "../core/config.js";
import { ProjectContext } from "../core/context.js";
import { detect } from "../core/detect.js";
import { diagnose, shouldFail } from "../core/diagnose.js";
import { applyFixes, formatPlan, planFixes } from "../core/fix.js";
import { checkToolchain } from "../core/toolchain.js";
import type { Report, Severity } from "../core/types.js";
import {
  formatHtml,
  formatJson,
  formatMarkdown,
  formatPretty,
  type ReportFormat,
} from "../reporters/index.js";

const program = new Command();
program
  .name("project-doctor")
  .description(
    "Diagnose project health: dependencies, environment, secrets, configuration and deployment readiness.",
  )
  .version(pkg.version, "-v, --version")
  .option("--no-color", "disable coloured output")
  .option("-q, --quiet", "only print the score line and errors")
  .option("--verbose", "include informational suggestions")
  .showHelpAfterError("(run with --help for usage)")
  .addHelpText(
    "after",
    `
Exit codes:
  0  healthy (no findings at or above --fail-on, score above --min-score)
  1  findings at or above the threshold, or score below --min-score
  2  invalid usage or configuration
  3  unexpected error

Project Doctor works offline by default. --online sends only package names and
version ranges to the public npm registry. Secret values are never printed.`,
  );

const g = () => program.opts<{ color?: boolean; quiet?: boolean; verbose?: boolean }>();
const c = () => colors(g().color === false ? false : undefined);

function severityArg(v: string): Severity {
  if (!["error", "warning", "info"].includes(v))
    throw new InvalidArgumentError("Expected error, warning or info.");
  return v as Severity;
}
function scoreArg(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100)
    throw new InvalidArgumentError("Expected an integer from 0 to 100.");
  return n;
}

function render(report: Report, format: ReportFormat): string {
  switch (format) {
    case "json":
      return formatJson(report);
    case "markdown":
      return formatMarkdown(report);
    case "html":
      return formatHtml(report);
    default: {
      const text = formatPretty(report, {
        color: g().color === false ? false : undefined,
        verbose: g().verbose,
        width: process.stdout.columns,
      });
      return g().quiet
        ? text
            .split("\n")
            .filter((l) => l.includes("Overall Health"))
            .join("\n")
        : text;
    }
  }
}

function write(text: string, output?: string, root = process.cwd()) {
  if (!output) return void process.stdout.write(`${text}\n`);
  const path = resolve(root, output);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text.endsWith("\n") ? text : `${text}\n`);
  process.stderr.write(`Report written to ${output}\n`);
}

interface CheckOpts {
  fix?: boolean;
  yes?: boolean;
  unsafe?: boolean;
  format: ReportFormat;
  output?: string;
  online?: boolean;
  ci?: boolean;
  failOn?: Severity;
  minScore?: number;
  config?: string;
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

async function runCheck(path: string | undefined, opts: CheckOpts) {
  const root = resolve(path ?? process.cwd());
  if (!existsSync(root)) throw new OJError("PD_PATH_NOT_FOUND", `Directory not found: ${root}`);
  const { config } = loadConfig(root, opts.config);
  const spinner = createSpinner({
    enabled: !opts.ci && !g().quiet && opts.format === "pretty" && !opts.output,
  });
  let report: Report;
  try {
    report = await diagnose({
      root,
      config,
      online: opts.online,
      onProgress: (m) => spinner.update(m),
    });
  } finally {
    spinner.stop();
  }
  write(render(report, opts.format), opts.output, root);

  if (opts.fix) {
    const plans = planFixes(report.diagnostics, { includeUnsafe: opts.unsafe });
    const col = c();
    if (plans.length === 0) {
      process.stderr.write(`\n${col.dim("No automatic fixes available.")}\n`);
    } else {
      process.stderr.write(`\n${col.bold("Proposed changes")}\n\n${formatPlan(root, plans, col)}`);
      const interactive = Boolean(process.stdin.isTTY) && !opts.ci;
      let proceed = Boolean(opts.yes);
      if (!proceed && interactive)
        proceed = await confirm(
          `Apply ${plans.length} fix(es)? Existing files are backed up first.`,
        );
      if (!proceed && !interactive && !opts.yes) {
        process.stderr.write(
          `${col.yellow("▲")} Not applied: run with --yes to apply fixes non-interactively.\n`,
        );
      }
      // Fixes that change behaviour need their own confirmation even with --yes.
      if (proceed && plans.some((p) => !p.safe)) {
        const unsafeOk = interactive
          ? await confirm(
              `${plans.filter((p) => !p.safe).length} fix(es) change behaviour (marked [changes behaviour]). Apply them too?`,
            )
          : false;
        if (!unsafeOk) {
          for (let i = plans.length - 1; i >= 0; i--) if (!plans[i]!.safe) plans.splice(i, 1);
          process.stderr.write(col.dim("Skipping fixes that change behaviour.\n"));
        }
      }
      if (proceed && plans.length) {
        const result = applyFixes(root, plans);
        process.stderr.write(
          `${col.green("✔")} Updated ${result.applied.length} file(s): ${result.applied.join(", ")}\n`,
        );
        if (result.backupDir)
          process.stderr.write(
            col.dim(
              `  Backups saved in ${result.backupDir}/ (add .project-doctor/ to .gitignore)\n`,
            ),
          );
        report = await diagnose({ root, config, online: opts.online });
        process.stderr.write(`  Health score is now ${report.score}/100.\n`);
      }
    }
  }
  const failOn = opts.failOn ?? config.failOn;
  const minScore = opts.minScore ?? config.minScore;
  process.exitCode = shouldFail(report, failOn, minScore) ? ExitCode.Findings : ExitCode.Success;
}

const formatOption = () =>
  new Option("-f, --format <format>", "output format")
    .choices(["pretty", "json", "markdown", "html"])
    .default("pretty");

for (const [name, description] of [
  ["check", "diagnose the project in the current (or given) directory"],
  ["analyze", "alias of check that takes a path, e.g. `project-doctor analyze ./service`"],
] as const) {
  program
    .command(name)
    .description(description)
    .argument("[path]", "project directory", undefined)
    .addOption(formatOption())
    .option("--fix", "preview safe fixes and apply them after confirmation")
    .option("-y, --yes", "apply safe fixes without prompting (use with --fix)")
    .option("--unsafe", "also offer fixes that change behaviour (always prompted)")
    .option("-o, --output <file>", "write the report to a file")
    .option("--online", "check the npm registry for outdated packages and advisories")
    .option("--ci", "non-interactive mode for CI")
    .option(
      "--fail-on <severity>",
      "exit 1 when findings reach this severity (default: error)",
      severityArg,
    )
    .option("--min-score <n>", "exit 1 when the score is below n", scoreArg)
    .option("-c, --config <file>", `config file (default: ${CONFIG_FILE})`)
    .action((path: string | undefined, opts: CheckOpts) => runCheck(path, opts));
}

program
  .command("report")
  .description("write a full report (HTML by default) without failing the build")
  .argument("[path]", "project directory")
  .addOption(
    new Option("-f, --format <format>", "report format")
      .choices(["html", "markdown", "json"])
      .default("html"),
  )
  .option("-o, --output <file>", "output file (default: project-doctor-report.<ext>)")
  .option("--online", "include registry checks")
  .action(
    async (
      path: string | undefined,
      opts: { format: ReportFormat; output?: string; online?: boolean },
    ) => {
      const root = resolve(path ?? process.cwd());
      const { config } = loadConfig(root);
      const report = await diagnose({ root, config, online: opts.online });
      const ext = opts.format === "markdown" ? "md" : opts.format;
      write(render(report, opts.format), opts.output ?? `project-doctor-report.${ext}`, root);
      process.stderr.write(`Health score: ${report.score}/100 (grade ${report.grade})\n`);
    },
  );

program
  .command("init")
  .description(`create ${CONFIG_FILE} with defaults`)
  .option("-f, --force", "overwrite an existing config")
  .action((opts: { force?: boolean }) => {
    const path = join(process.cwd(), CONFIG_FILE);
    if (existsSync(path) && !opts.force)
      throw new OJError("PD_CONFIG_EXISTS", `${CONFIG_FILE} already exists.`, {
        hint: "Use --force to overwrite it.",
      });
    writeFileSync(
      path,
      `${JSON.stringify({ ignore: [], rules: {}, disable: [], failOn: "error" }, null, 2)}\n`,
    );
    process.stdout.write(
      `${c().green("✔")} Created ${CONFIG_FILE}\nNext: ${c().bold("npx @oj-labs/project-doctor check")}\n`,
    );
  });

program
  .command("doctor")
  .description(
    "check your local toolchain against what the project expects (Node, package manager, git, Docker)",
  )
  .argument("[path]", "project directory")
  .action((path?: string) => {
    const root = resolve(path ?? process.cwd());
    const ctx = new ProjectContext({ root });
    ctx.detection = detect(ctx);
    const col = c();
    const checks = checkToolchain(ctx.packageJson, {
      docker: ctx.detection.tools.includes("Docker"),
      python: ctx.detection.languages.includes("Python"),
      go: ctx.detection.languages.includes("Go"),
    });
    const icon = { ok: col.green("✔"), warning: col.yellow("▲"), missing: col.red("✖") };
    process.stdout.write(`${col.bold("Project Doctor")} ${col.dim("· toolchain")}\n\n`);
    process.stdout.write(
      `${table(checks.map((ch) => [icon[ch.status], col.bold(ch.tool), ch.version ?? "—", col.dim(ch.message)]))}\n`,
    );
    process.exitCode = checks.some((ch) => ch.status !== "ok")
      ? ExitCode.Findings
      : ExitCode.Success;
  });

program.exitOverride((err) => {
  if (err.code === "commander.helpDisplayed" || err.code === "commander.version") process.exit(0);
  throw err;
});

program.parseAsync(process.argv).catch((err: unknown) => {
  const col = c();
  if (err instanceof OJError) {
    process.stderr.write(`${col.red("✖")} ${err.message} ${col.dim(`[${err.code}]`)}\n`);
    if (err.hint) process.stderr.write(`  ${col.dim(err.hint)}\n`);
    process.exitCode = /CONFIG|PATH_NOT_FOUND|EXISTS|PLUGIN/.test(err.code)
      ? ExitCode.Usage
      : ExitCode.Internal;
  } else if (String((err as { code?: string })?.code ?? "").startsWith("commander.")) {
    process.exitCode = ExitCode.Usage;
  } else {
    process.stderr.write(`${col.red("✖")} Unexpected error: ${errorMessage(err)}\n`);
    process.exitCode = ExitCode.Internal;
  }
});
