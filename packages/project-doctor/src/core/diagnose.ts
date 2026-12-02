import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { OJError } from "@oj-labs/shared";
import pkg from "../../package.json";
import { builtinAnalyzers } from "../analyzers/index.js";
import type { DoctorConfig } from "./config.js";
import { ProjectContext } from "./context.js";
import { detect } from "./detect.js";
import { categoryResults, computeScore, gradeFor } from "./score.js";
import type { Analyzer, Category, Diagnostic, Report, Severity } from "./types.js";

export interface DiagnoseOptions {
  root: string;
  config?: Partial<DoctorConfig>;
  online?: boolean;
  analyzers?: Analyzer[];
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  onProgress?: (message: string) => void;
}

const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, error: 2 };

export async function loadPlugins(paths: string[], root: string): Promise<Analyzer[]> {
  const out: Analyzer[] = [];
  for (const p of paths) {
    let mod: Record<string, unknown>;
    try {
      mod = (await import(pathToFileURL(resolve(root, p)).href)) as Record<string, unknown>;
    } catch (err) {
      throw new OJError(
        "PD_PLUGIN_LOAD_FAILED",
        `Could not load plugin ${p}: ${(err as Error).message}`,
      );
    }
    const exported = mod.default ?? mod.analyzers ?? mod.analyzer;
    for (const a of Array.isArray(exported) ? exported : [exported]) {
      const candidate = a as Partial<Analyzer>;
      if (
        !candidate ||
        typeof candidate.id !== "string" ||
        typeof candidate.run !== "function" ||
        typeof candidate.appliesTo !== "function" ||
        !Array.isArray(candidate.categories)
      ) {
        throw new OJError(
          "PD_PLUGIN_INVALID",
          `Plugin ${p} must export analyzers with id, categories, appliesTo() and run().`,
        );
      }
      out.push(candidate as Analyzer);
    }
  }
  return out;
}

/** Runs every applicable analyzer and builds the report. Never modifies the project. */
export async function diagnose(options: DiagnoseOptions): Promise<Report> {
  const started = performance.now();
  const root = resolve(options.root);
  const config = options.config ?? {};
  const progress = options.onProgress ?? (() => {});
  const ctx = new ProjectContext({
    root,
    ignore: config.ignore,
    online: options.online,
    fetch: options.fetch,
    env: options.env,
  });

  progress("Indexing files");
  ctx.files();
  ctx.detection = detect(ctx);

  const plugins = await loadPlugins(config.plugins ?? [], root);
  const all = [...(options.analyzers ?? builtinAnalyzers), ...plugins].filter(
    (a) => !(config.disable ?? []).includes(a.id),
  );
  const diagnostics: Diagnostic[] = [];
  const checked = new Set<Category>();
  const ran: string[] = [];

  for (const analyzer of all) {
    if (!analyzer.appliesTo(ctx)) continue;
    progress(`Checking ${analyzer.name.toLowerCase()}`);
    ran.push(analyzer.id);
    analyzer.categories.forEach((c) => checked.add(c));
    try {
      diagnostics.push(...(await analyzer.run(ctx)));
    } catch (err) {
      // One broken analyzer must not hide the results of the others.
      diagnostics.push({
        id: "PD-INTERNAL",
        category: analyzer.categories[0] ?? "structure",
        severity: "warning",
        title: `Analyzer "${analyzer.id}" failed`,
        message: (err as Error).message,
        remediation:
          "Please report this at https://github.com/oj-labs-hq/oj-labs/issues with the project layout (no secrets).",
      });
    }
  }

  const rules = config.rules ?? {};
  const final = diagnostics
    .filter((d) => rules[d.id] !== "off")
    .map((d) =>
      rules[d.id] && rules[d.id] !== "off" ? { ...d, severity: rules[d.id] as Severity } : d,
    )
    .sort(
      (a, b) =>
        SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
        a.category.localeCompare(b.category) ||
        a.id.localeCompare(b.id) ||
        (a.file ?? "").localeCompare(b.file ?? ""),
    );

  if (ctx.scanTruncated) {
    final.push({
      id: "PD-SCAN-001",
      category: "structure",
      severity: "info",
      title: "Scan truncated",
      message: "The project has more files than the scan limit; some files were not inspected.",
      remediation: "Add large generated directories to `ignore` in .project-doctor.json.",
    });
  }

  const score = computeScore(final);
  return {
    tool: "project-doctor",
    schemaVersion: 1,
    version: pkg.version,
    root,
    generatedAt: new Date().toISOString(),
    detection: ctx.detection,
    score,
    grade: gradeFor(score),
    categories: categoryResults(final, checked),
    diagnostics: final,
    summary: {
      error: final.filter((d) => d.severity === "error").length,
      warning: final.filter((d) => d.severity === "warning").length,
      info: final.filter((d) => d.severity === "info").length,
    },
    stats: {
      filesScanned: ctx.files().length,
      durationMs: performance.now() - started,
      analyzers: ran,
      online: Boolean(options.online),
    },
  };
}

export function shouldFail(report: Report, failOn: Severity, minScore?: number): boolean {
  if (minScore !== undefined && report.score < minScore) return true;
  return report.diagnostics.some((d) => SEVERITY_RANK[d.severity] >= SEVERITY_RANK[failOn]);
}
