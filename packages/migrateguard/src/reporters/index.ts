import { colors, symbols, wrap, formatDuration, type Colors } from "@oj-labs/shared";
import type { AnalysisResult, Finding, Severity } from "../core/types.js";

export type ReportFormat = "pretty" | "json" | "markdown" | "sarif" | "github";

const LABEL: Record<Severity, string> = {
  critical: "CRITICAL",
  error: "ERROR",
  warning: "WARNING",
  info: "INFO",
};

function severityColor(c: Colors, s: Severity): (t: string) => string {
  return s === "critical"
    ? (t) => c.bold(c.red(t))
    : s === "error"
      ? c.red
      : s === "warning"
        ? c.yellow
        : c.cyan;
}

export interface PrettyOptions {
  color?: boolean;
  verbose?: boolean;
  width?: number;
}

const STATUS_TEXT = { pass: "PASS", review: "REVIEW REQUIRED", fail: "FAILED" } as const;

export function formatPretty(result: AnalysisResult, options: PrettyOptions = {}): string {
  const c = colors(options.color);
  const width = Math.min(options.width ?? 100, 120);
  const out: string[] = [];
  out.push(`${c.bold("MigrateGuard")} ${c.dim(`· ${result.dialect}`)}`);
  out.push("");
  const n = result.migrationsAnalyzed.length;
  out.push(
    `Analysed ${n} migration${n === 1 ? "" : "s"}${result.migrationsSkipped.length ? c.dim(` (${result.migrationsSkipped.length} already applied or baselined)`) : ""} in ${formatDuration(result.durationMs)}.`,
  );
  if (result.database?.connected) {
    out.push(
      c.dim(
        `Database: connected read-only${result.database.serverVersion ? ` (server ${result.database.serverVersion})` : ""}${
          result.database.historyTable
            ? `, ${result.database.appliedMigrations} applied in ${result.database.historyTable}`
            : ""
        }`,
      ),
    );
  }
  out.push("");

  const visible = options.verbose
    ? result.findings
    : result.findings.filter((f) => f.severity !== "info");
  const hiddenInfo = result.findings.length - visible.length;

  if (visible.length === 0) {
    out.push(`${c.green(symbols.ok)} No issues found.`);
  } else {
    out.push(`Found ${visible.length} issue${visible.length === 1 ? "" : "s"}:`);
    out.push("");
    let lastFile = "";
    for (const f of visible) {
      if (f.file !== lastFile) {
        out.push(c.underline(f.file));
        lastFile = f.file;
      }
      const color = severityColor(c, f.severity);
      const loc = f.line ? c.dim(`:${f.line}`) : "";
      const tag = f.confidence === "heuristic" ? c.dim(" (heuristic)") : "";
      out.push(
        `  ${color(LABEL[f.severity].padEnd(8))}  ${c.bold(f.ruleId)}${loc}  ${f.message}${tag}`,
      );
      if (f.snippet) out.push(`            ${c.dim(`│ ${f.snippet}`)}`);
      if (options.verbose) {
        out.push(
          `            ${c.dim("Why:")} ${wrap(f.explanation, width - 17, "                 ")}`,
        );
        out.push(
          `            ${c.dim("Impact:")} ${wrap(f.impact, width - 20, "                    ")}`,
        );
      }
      out.push(
        `            ${c.green("Fix:")} ${wrap(f.remediation, width - 17, "                 ")}`,
      );
      if (options.verbose) out.push(`            ${c.dim(f.docsUrl)}`);
      out.push("");
    }
  }
  if (hiddenInfo > 0)
    out.push(
      c.dim(
        `${hiddenInfo} informational note${hiddenInfo === 1 ? "" : "s"} hidden; use --verbose to show.`,
      ),
    );

  const s = result.summary;
  const counts = [
    s.critical && severityColor(c, "critical")(`${s.critical} critical`),
    s.error && c.red(`${s.error} error${s.error === 1 ? "" : "s"}`),
    s.warning && c.yellow(`${s.warning} warning${s.warning === 1 ? "" : "s"}`),
    s.info && c.cyan(`${s.info} info`),
  ].filter(Boolean);
  if (counts.length) out.push(counts.join(c.dim(" · ")));
  const statusColor =
    result.status === "pass" ? c.green : result.status === "review" ? c.yellow : c.red;
  out.push(
    `Result: ${c.bold(statusColor(STATUS_TEXT[result.status]))}${result.status === "fail" ? c.dim(` (threshold: ${result.failOn})`) : ""}`,
  );
  return out.join("\n");
}

export function formatJson(result: AnalysisResult): string {
  return JSON.stringify({ tool: "migrateguard", schemaVersion: 1, ...result }, null, 2);
}

export function formatMarkdown(result: AnalysisResult): string {
  const icon = { pass: "✅", review: "⚠️", fail: "❌" }[result.status];
  const lines = [
    `## ${icon} MigrateGuard: ${STATUS_TEXT[result.status]}`,
    "",
    `Analysed **${result.migrationsAnalyzed.length}** migration(s) for **${result.dialect}**. ` +
      `${result.summary.critical} critical · ${result.summary.error} error · ${result.summary.warning} warning · ${result.summary.info} info.`,
    "",
  ];
  if (result.findings.length) {
    lines.push("| Severity | Rule | Location | Issue |", "| --- | --- | --- | --- |");
    for (const f of result.findings) {
      const loc = `\`${f.file}${f.line ? `:${f.line}` : ""}\``;
      lines.push(
        `| ${LABEL[f.severity]} | [${f.ruleId}](${f.docsUrl}) | ${loc} | ${f.message.replace(/\|/g, "\\|")} |`,
      );
    }
    lines.push("", "<details><summary>Remediation</summary>", "");
    for (const f of result.findings)
      lines.push(`- **${f.ruleId}** (${f.file}${f.line ? `:${f.line}` : ""}): ${f.remediation}`);
    lines.push("", "</details>");
  }
  return lines.join("\n");
}

/** SARIF 2.1.0 for GitHub code scanning and other static analysis dashboards. */
export function formatSarif(result: AnalysisResult, version: string): string {
  const rules = new Map<string, Finding>();
  for (const f of result.findings) if (!rules.has(f.ruleId)) rules.set(f.ruleId, f);
  const level = (s: Severity) =>
    s === "critical" || s === "error" ? "error" : s === "warning" ? "warning" : "note";
  return JSON.stringify(
    {
      $schema: "https://json.schemastore.org/sarif-2.1.0.json",
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: {
              name: "MigrateGuard",
              version,
              informationUri:
                "https://github.com/oj-labs-hq/oj-labs/tree/main/packages/migrateguard",
              rules: [...rules.values()].map((f) => ({
                id: f.ruleId,
                shortDescription: { text: f.title },
                fullDescription: { text: f.explanation },
                help: { text: f.remediation },
                helpUri: f.docsUrl,
                defaultConfiguration: { level: level(f.severity) },
              })),
            },
          },
          results: result.findings.map((f) => ({
            ruleId: f.ruleId,
            level: level(f.severity),
            message: { text: `${f.message} ${f.remediation}` },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: f.file },
                  ...(f.line
                    ? {
                        region: { startLine: f.line, ...(f.endLine ? { endLine: f.endLine } : {}) },
                      }
                    : {}),
                },
              },
            ],
          })),
        },
      ],
    },
    null,
    2,
  );
}

/** GitHub Actions workflow commands: findings appear as annotations on the pull request diff. */
export function formatGithub(result: AnalysisResult): string {
  const escape = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const prop = (s: string) => escape(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
  return result.findings
    .map((f) => {
      const cmd =
        f.severity === "critical" || f.severity === "error"
          ? "error"
          : f.severity === "warning"
            ? "warning"
            : "notice";
      const loc = `file=${prop(f.file)}${f.line ? `,line=${f.line}` : ""}${f.endLine ? `,endLine=${f.endLine}` : ""}`;
      return `::${cmd} ${loc},title=${prop(`${f.ruleId} ${f.title}`)}::${escape(`${f.message} Fix: ${f.remediation}`)}`;
    })
    .join("\n");
}
