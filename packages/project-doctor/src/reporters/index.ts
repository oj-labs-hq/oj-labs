import { colors, padEnd, wrap, formatDuration, type Colors } from "@oj-labs/shared";
import type { CategoryStatus, Diagnostic, Report, Severity } from "../core/types.js";

export type ReportFormat = "pretty" | "json" | "markdown" | "html";

const STATUS_LABEL: Record<CategoryStatus, string> = {
  pass: "PASS",
  warning: "WARNING",
  fail: "FAIL",
  skipped: "—",
};

function statusColor(c: Colors, s: CategoryStatus) {
  return s === "pass" ? c.green : s === "warning" ? c.yellow : s === "fail" ? c.red : c.dim;
}
function sevColor(c: Colors, s: Severity) {
  return s === "error" ? c.red : s === "warning" ? c.yellow : c.cyan;
}

export function formatPretty(
  report: Report,
  options: { color?: boolean; verbose?: boolean; width?: number } = {},
): string {
  const c = colors(options.color);
  const width = Math.min(options.width ?? 100, 110);
  const d = report.detection;
  const out: string[] = [c.bold("Project Doctor"), ""];
  out.push(`${c.dim("Project:")}         ${d.name}`);
  if (d.primary)
    out.push(
      `${c.dim("Framework:")}       ${d.frameworks.length ? d.frameworks.join(", ") : d.primary}`,
    );
  if (d.languages.length) out.push(`${c.dim("Languages:")}       ${d.languages.join(", ")}`);
  if (d.packageManager) out.push(`${c.dim("Package Manager:")} ${d.packageManager}`);
  if (d.databases.length) out.push(`${c.dim("Databases:")}       ${d.databases.join(", ")}`);
  out.push("", c.bold("Health Summary"), "");
  for (const cat of report.categories) {
    if (cat.status === "skipped" && !options.verbose) continue;
    const counts = [
      cat.errors && `${cat.errors} error${cat.errors > 1 ? "s" : ""}`,
      cat.warnings && `${cat.warnings} warning${cat.warnings > 1 ? "s" : ""}`,
    ]
      .filter(Boolean)
      .join(", ");
    out.push(
      `  ${padEnd(cat.label, 14)} ${statusColor(c, cat.status)(padEnd(STATUS_LABEL[cat.status], 8))} ${c.dim(counts)}`.trimEnd(),
    );
  }
  const scoreColor = report.score >= 80 ? c.green : report.score >= 60 ? c.yellow : c.red;
  out.push(
    "",
    `${c.bold("Overall Health:")} ${scoreColor(c.bold(`${report.score}/100`))} ${c.dim(`(grade ${report.grade})`)}`,
  );

  const shown = options.verbose
    ? report.diagnostics
    : report.diagnostics.filter((x) => x.severity !== "info");
  const attention = report.diagnostics.filter((x) => x.severity !== "info").length;
  out.push(`${c.bold("Issues requiring attention:")} ${attention}`);
  if (shown.length) out.push("");
  for (const x of shown) {
    const loc = x.file ? c.dim(` ${x.file}${x.line ? `:${x.line}` : ""}`) : "";
    out.push(
      `${sevColor(c, x.severity)(padEnd(x.severity.toUpperCase(), 8))} ${c.bold(x.id)} ${x.title}${loc}`,
    );
    out.push(`         ${wrap(x.message, width - 9, "         ")}`);
    const tag = x.fix
      ? c.dim(x.fix.safe ? "  [auto-fixable]" : "  [fix available with --unsafe]")
      : "";
    out.push(`         ${c.green("→")} ${wrap(x.remediation, width - 11, "           ")}${tag}`);
  }
  const hidden = report.diagnostics.length - shown.length;
  out.push("");
  if (hidden > 0)
    out.push(c.dim(`${hidden} informational suggestion(s) hidden; use --verbose to see them.`));
  const fixable = report.diagnostics.filter((x) => x.fix?.safe).length;
  if (fixable > 0)
    out.push(c.dim(`${fixable} issue(s) can be fixed automatically: project-doctor check --fix`));
  out.push(
    c.dim(
      `Scanned ${report.stats.filesScanned} files in ${formatDuration(report.stats.durationMs)}${report.stats.online ? " (online checks enabled)" : ""}.`,
    ),
  );
  return out.join("\n");
}

export function formatJson(report: Report): string {
  // Fix payloads contain generated file content; machine output only says whether a fix exists.
  return JSON.stringify(
    {
      ...report,
      diagnostics: report.diagnostics.map(({ fix, ...d }) => ({
        ...d,
        fixable: fix ? (fix.safe ? "safe" : "unsafe") : null,
      })),
    },
    null,
    2,
  );
}

export function formatMarkdown(report: Report): string {
  const icon: Record<CategoryStatus, string> = {
    pass: "✅",
    warning: "⚠️",
    fail: "❌",
    skipped: "➖",
  };
  const lines = [
    `# Project Doctor report: ${report.detection.name}`,
    "",
    `**Health score: ${report.score}/100 (grade ${report.grade})** · ${report.summary.error} errors · ${report.summary.warning} warnings · ${report.summary.info} suggestions`,
    "",
    `Detected: ${[...report.detection.frameworks, ...report.detection.languages].join(", ") || "unknown"}${report.detection.packageManager ? ` · package manager: ${report.detection.packageManager}` : ""}`,
    "",
    "| Area | Status | Errors | Warnings |",
    "| --- | --- | --- | --- |",
    ...report.categories.map(
      (c) =>
        `| ${c.label} | ${icon[c.status]} ${STATUS_LABEL[c.status]} | ${c.errors} | ${c.warnings} |`,
    ),
    "",
  ];
  if (report.diagnostics.length) {
    lines.push("## Findings", "");
    for (const d of report.diagnostics) {
      lines.push(
        `### ${d.severity === "error" ? "🔴" : d.severity === "warning" ? "🟡" : "🔵"} ${d.id}: ${d.title}`,
        "",
        d.message,
        "",
      );
      if (d.file) lines.push(`Location: \`${d.file}${d.line ? `:${d.line}` : ""}\``, "");
      lines.push(`**Fix:** ${d.remediation}`, "");
    }
  }
  lines.push(
    `<sub>Generated by Project Doctor ${report.version} on ${report.generatedAt}. Score = 100 − (10 × errors + 3 × warnings), max 3 per rule.</sub>`,
  );
  return lines.join("\n");
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Self-contained HTML report (no external assets), using the OJ Labs palette. */
export function formatHtml(report: Report): string {
  const row = (d: Diagnostic) => `
      <li class="finding ${d.severity}">
        <div class="head"><span class="sev">${d.severity}</span><code>${esc(d.id)}</code><strong>${esc(d.title)}</strong>${d.file ? `<span class="loc">${esc(d.file)}${d.line ? `:${d.line}` : ""}</span>` : ""}</div>
        <p>${esc(d.message)}</p>
        <p class="fix">→ ${esc(d.remediation)}</p>
      </li>`;
  const scoreClass = report.score >= 80 ? "good" : report.score >= 60 ? "fair" : "poor";
  const stack =
    [...report.detection.frameworks, ...report.detection.languages].join(" · ") || "Unknown stack";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Project Doctor · ${esc(report.detection.name)}</title>
<style>
  :root { --bg:#fafaf9; --panel:#ffffff; --text:#1c1917; --muted:#78716c; --border:#e7e5e4; --accent:#0f766e; --error:#b91c1c; --warning:#b45309; --info:#0369a1; --good:#15803d; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0c0a09; --panel:#1c1917; --text:#f5f5f4; --muted:#a8a29e; --border:#292524; --accent:#2dd4bf; --error:#f87171; --warning:#fbbf24; --info:#38bdf8; --good:#4ade80; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width:960px; margin:0 auto; padding:40px 16px 64px; }
  header { display:flex; justify-content:space-between; align-items:flex-end; gap:24px; flex-wrap:wrap; border-bottom:1px solid var(--border); padding-bottom:24px; }
  .brand { display:flex; align-items:center; gap:8px; font-size:13px; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); }
  .brand .mark { width:22px; height:auto; fill:var(--accent); flex:none; }
  h1 { margin:4px 0 6px; font-size:28px; }
  .meta { color:var(--muted); font-size:14px; }
  .score { text-align:right; }
  .score b { font-size:48px; line-height:1; font-variant-numeric:tabular-nums; }
  .score.good b { color:var(--good); } .score.fair b { color:var(--warning); } .score.poor b { color:var(--error); }
  .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:10px; margin:28px 0; }
  .cat { background:var(--panel); border:1px solid var(--border); border-radius:8px; padding:12px 14px; }
  .cat span { display:block; font-size:12px; color:var(--muted); }
  .cat b.pass { color:var(--good); } .cat b.warning { color:var(--warning); } .cat b.fail { color:var(--error); } .cat b.skipped { color:var(--muted); }
  ul { list-style:none; padding:0; margin:0; display:grid; gap:10px; }
  .finding { background:var(--panel); border:1px solid var(--border); border-left:3px solid var(--info); border-radius:8px; padding:14px 16px; }
  .finding.error { border-left-color:var(--error); } .finding.warning { border-left-color:var(--warning); }
  .head { display:flex; gap:10px; align-items:baseline; flex-wrap:wrap; }
  .sev { font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); width:58px; }
  code, .loc { font:12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  code { color:var(--accent); }
  .loc { margin-left:auto; color:var(--muted); overflow-wrap:anywhere; }
  .finding p { margin:6px 0 0; } .fix { color:var(--muted); }
  footer { margin-top:32px; color:var(--muted); font-size:13px; }
</style>
</head>
<body>
<main>
  <header>
    <div>
      <div class="brand"><svg class="mark" viewBox="330 183 825 630" aria-hidden="true"><path d="M628 789.7A293 293 0 1 1 930 553L656 768V648.4A160 160 0 1 0 628 648.4Z"/><path d="M956 203H1135V538A255 255 0 0 1 880 793H669.4L932.4 586.5Q956 568 956 538Z"/></svg>OJ Labs · Project Doctor</div>
      <h1>${esc(report.detection.name)}</h1>
      <div class="meta">${esc(stack)}${report.detection.packageManager ? ` · ${esc(report.detection.packageManager)}` : ""}</div>
    </div>
    <div class="score ${scoreClass}"><b>${report.score}</b><div class="meta">health score · grade ${report.grade}</div></div>
  </header>
  <section class="grid">
    ${report.categories.map((c) => `<div class="cat"><span>${esc(c.label)}</span><b class="${c.status}">${STATUS_LABEL[c.status]}</b></div>`).join("\n    ")}
  </section>
  <h2>Findings (${report.diagnostics.length})</h2>
  <ul>${report.diagnostics.map(row).join("")}
  </ul>
  <footer>Generated ${esc(report.generatedAt)} by Project Doctor ${esc(report.version)}. Score = 100 − (10 × errors + 3 × warnings), each rule counted at most three times. No secret values are included in this report.</footer>
</main>
</body>
</html>
`;
}
