import type { MigrationHistory } from "../adapters/types.js";
import { builtinRules, crossFileRules } from "../rules/builtin.js";
import { parseStatement } from "../sql/parser.js";
import { splitStatements } from "../sql/splitter.js";
import { compareVersions } from "./versions.js";
import { SchemaModel } from "./schema.js";
import {
  SEVERITY_ORDER,
  type Dialect,
  type Finding,
  type FindingInput,
  type MigrationFile,
  type ParsedMigration,
  type ParsedStatement,
  type ResultStatus,
  type Rule,
  type RuleContext,
  type RuleSetting,
  type Severity,
} from "./types.js";

export const DOCS_BASE =
  "https://github.com/oj-labs-hq/oj-labs/blob/main/apps/docs/migrateguard/rules.md";

export const docsUrlFor = (ruleId: string) => `${DOCS_BASE}#${ruleId.toLowerCase()}`;

export function parseMigration(file: MigrationFile, dialect: Dialect): ParsedMigration {
  const { statements, errors } = splitStatements(file.content, dialect);
  const parsed: ParsedStatement[] = statements.map((raw) => ({
    ast: parseStatement(raw, dialect),
    text: raw.text,
  }));
  return { file, statements: parsed, syntaxErrors: errors };
}

interface Suppressions {
  file: Set<string> | "all" | undefined;
  lines: Map<number, Set<string> | "all">;
}

const SUPPRESS = /migrateguard-disable(-next-line)?(?:\s+([A-Za-z0-9_,\s-]+?))?\s*(?:\*\/)?\s*$/;

/**
 * Inline suppressions, written as SQL comments:
 *   -- migrateguard-disable-next-line MG001       (next statement only)
 *   -- migrateguard-disable MG010, MG025          (whole file)
 * Suppressions should say why in the same comment; reviewers see them in the diff.
 */
export function parseSuppressions(content: string): Suppressions {
  const lines = content.split(/\r?\n/);
  const result: Suppressions = { file: undefined, lines: new Map() };
  lines.forEach((line, idx) => {
    const commentStart = line.search(/--|\/\*|#/);
    if (commentStart === -1) return;
    const m = SUPPRESS.exec(line.slice(commentStart));
    if (!m) return;
    const ids = m[2]
      ? new Set(
          m[2]
            .split(/[,\s]+/)
            .map((s) => s.trim().toUpperCase())
            .filter((s) => /^[A-Z]+[0-9]+$/.test(s) || /^[A-Z][A-Z0-9-]+$/.test(s)),
        )
      : undefined;
    const value: Set<string> | "all" = ids && ids.size > 0 ? ids : "all";
    if (m[1]) {
      // Target the next line that contains SQL (skip blanks and further comments).
      let target = idx + 1;
      while (target < lines.length && /^\s*(--.*|#.*)?$/.test(lines[target]!)) target++;
      result.lines.set(target + 1, value);
    } else {
      result.file = value;
    }
  });
  return result;
}

const matchesSuppression = (s: Set<string> | "all" | undefined, rule: Rule) =>
  s === "all" || (s !== undefined && (s.has(rule.id) || s.has(rule.name.toUpperCase())));

function snippet(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > 140 ? `${oneLine.slice(0, 139)}…` : oneLine;
}

export function settingFor(
  rule: { id: string; name: string },
  settings: Record<string, RuleSetting>,
): RuleSetting | undefined {
  return settings[rule.id] ?? settings[rule.id.toLowerCase()] ?? settings[rule.name];
}

export interface AnalyzeOptions {
  dialect: Dialect;
  migrations: MigrationFile[];
  rules?: Rule[];
  ruleSettings?: Record<string, RuleSetting>;
  /** Paths to analyse. Others are only replayed to build schema state. Defaults to all. */
  analyze?: (file: MigrationFile) => boolean;
  /** Schema read from a live database. When present, applied migrations are not replayed. */
  databaseSchema?: SchemaModel;
  history?: MigrationHistory;
  assumeExistingTables?: string[];
  smallTableRows?: number;
  serverVersion?: number;
}

export interface AnalyzeOutput {
  findings: Finding[];
  analyzed: string[];
  skipped: string[];
  /** Schema after all migrations, useful for drift comparison. */
  finalSchema: SchemaModel;
}

/** True when a migration file corresponds to a history entry recorded by a migration tool. */
export function isApplied(file: MigrationFile, history: MigrationHistory | undefined): boolean {
  if (!history) return false;
  const stem = file.name.replace(/\.sql$/i, "");
  const dir = file.path.split("/").slice(-2, -1)[0] ?? "";
  return history.applied.some(
    (a) =>
      a.id === file.version ||
      a.id === stem ||
      a.id === file.name ||
      a.id === dir ||
      a.id === file.path ||
      stem.startsWith(`${a.id}_`),
  );
}

export async function analyzeMigrations(options: AnalyzeOptions): Promise<AnalyzeOutput> {
  const rules = options.rules ?? builtinRules;
  const settings = options.ruleSettings ?? {};
  const smallTableRows = options.smallTableRows ?? 10_000;
  const findings: Finding[] = [];
  const analyzed: string[] = [];
  const skipped: string[] = [];

  let schema: SchemaModel;
  if (options.databaseSchema) {
    schema = options.databaseSchema.clone();
  } else {
    schema = new SchemaModel();
    // Replaying every migration from the first file gives a complete picture of the schema.
    schema.source = "migrations";
  }
  for (const t of options.assumeExistingTables ?? []) {
    const key = t.toLowerCase();
    if (!schema.hasTable(key))
      schema.tables.set(key, { name: key, columns: new Map(), indexes: [], foreignKeys: [] });
  }

  // Tables created by migrations that have not reached the database yet are empty at deploy time.
  const pendingCreated = new Set<string>();
  const activeRules = rules.filter(
    (r) =>
      settingFor(r, settings) !== "off" && (!r.dialects || r.dialects.includes(options.dialect)),
  );

  for (const file of options.migrations) {
    const parsed = parseMigration(file, options.dialect);
    const applied = isApplied(file, options.history);

    if (applied && options.databaseSchema) {
      skipped.push(file.path);
      continue; // already reflected in the live schema
    }

    const shouldAnalyze = !applied && (options.analyze ? options.analyze(file) : true);
    if (shouldAnalyze) {
      analyzed.push(file.path);
      const before = schema.clone();
      const suppressions = parseSuppressions(file.content);
      const createdInFile: Array<{ table: string; line: number }> = [];
      for (const s of parsed.statements)
        if (s.ast.kind === "create_table")
          createdInFile.push({ table: s.ast.table, line: s.ast.line });

      for (const rule of activeRules) {
        const override = settingFor(rule, settings);
        const ctx: RuleContext = {
          dialect: options.dialect,
          migration: parsed,
          schemaBefore: before,
          serverVersion: options.serverVersion,
          isNewTable: (table, beforeLine) =>
            pendingCreated.has(table) ||
            createdInFile.some((c) => c.table === table && c.line <= beforeLine),
          isSmallTable: (table) => {
            const rows = before.table(table)?.rowEstimate;
            return rows !== undefined && rows < smallTableRows;
          },
          report: (stmt: ParsedStatement | undefined, input: FindingInput = {}) => {
            const line = input.line ?? stmt?.ast.line;
            if (matchesSuppression(suppressions.file, rule)) return;
            if (line !== undefined && matchesSuppression(suppressions.lines.get(line), rule))
              return;
            findings.push({
              ruleId: rule.id,
              severity:
                override && override !== "off" ? override : (input.severity ?? rule.severity),
              confidence: input.confidence ?? rule.confidence,
              title: rule.title,
              message: input.message ?? rule.title,
              explanation: rule.explanation,
              impact: rule.impact,
              remediation: input.remediation ?? rule.remediation,
              docsUrl: docsUrlFor(rule.id),
              file: file.path,
              line,
              endLine: input.endLine ?? stmt?.ast.endLine,
              snippet: input.snippet ?? (stmt ? snippet(stmt.text) : undefined),
            });
          },
        };
        await rule.check(ctx);
      }
      for (const c of createdInFile) if (options.history) pendingCreated.add(c.table);
    } else if (!applied) {
      skipped.push(file.path);
    } else {
      skipped.push(file.path);
    }

    for (const s of parsed.statements) schema.apply(s.ast, file.path);
  }

  findings.push(...orderingFindings(options.migrations, options.history, settings));
  findings.sort(
    (a, b) =>
      SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity] ||
      a.file.localeCompare(b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      a.ruleId.localeCompare(b.ruleId),
  );
  return { findings, analyzed, skipped, finalSchema: schema };
}

function orderingFindings(
  migrations: MigrationFile[],
  history: MigrationHistory | undefined,
  settings: Record<string, RuleSetting>,
): Finding[] {
  const out: Finding[] = [];
  const [ordering, drift] = crossFileRules as [
    (typeof crossFileRules)[number],
    (typeof crossFileRules)[number],
  ];
  const make = (rule: typeof ordering, file: string, message: string): Finding | undefined => {
    const s = settingFor(rule, settings);
    if (s === "off") return undefined;
    return {
      ruleId: rule.id,
      severity: s ?? rule.severity,
      confidence: rule.confidence,
      title: rule.title,
      message,
      explanation: rule.explanation,
      impact: rule.impact,
      remediation: rule.remediation,
      docsUrl: docsUrlFor(rule.id),
      file,
    };
  };

  const byVersion = new Map<string, MigrationFile[]>();
  for (const m of migrations) {
    if (!/^\d/.test(m.version)) continue;
    byVersion.set(m.version, [...(byVersion.get(m.version) ?? []), m]);
  }
  for (const [version, files] of byVersion) {
    if (files.length > 1) {
      const f = make(
        ordering,
        files[1]!.path,
        `Version ${version} is used by ${files.length} migrations: ${files.map((x) => x.path).join(", ")}.`,
      );
      if (f) out.push(f);
    }
  }

  if (history) {
    const applied = migrations.filter((m) => isApplied(m, history));
    const latest = applied.reduce<string | undefined>(
      (max, m) => (max === undefined || compareVersions(m.version, max) > 0 ? m.version : max),
      undefined,
    );
    if (latest !== undefined) {
      for (const m of migrations) {
        if (!isApplied(m, history) && compareVersions(m.version, latest) < 0) {
          const f = make(
            ordering,
            m.path,
            `Pending migration sorts before the latest applied migration (${latest}); it will run out of order.`,
          );
          if (f) out.push(f);
        }
      }
    }
    for (const entry of history.applied) {
      const onDisk = migrations.some((m) => isApplied(m, { ...history, applied: [entry] }));
      if (!onDisk) {
        const f = make(
          drift,
          history.table,
          `"${entry.id}" is recorded in ${history.table} but has no matching file.`,
        );
        if (f) out.push(f);
      }
    }
  }
  return out;
}

export function summarize(findings: Finding[]): Record<Severity, number> {
  const summary: Record<Severity, number> = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const f of findings) summary[f.severity]++;
  return summary;
}

/** `fail` when anything meets the threshold, `review` for lesser warnings, else `pass`. */
export function statusFor(findings: Finding[], failOn: Severity): ResultStatus {
  if (findings.some((f) => SEVERITY_ORDER[f.severity] >= SEVERITY_ORDER[failOn])) return "fail";
  if (findings.some((f) => SEVERITY_ORDER[f.severity] >= SEVERITY_ORDER.warning)) return "review";
  return "pass";
}

/**
 * Analyses a single SQL string with no surrounding schema knowledge. Every table that is not
 * created in the same SQL is assumed to exist and contain data.
 */
export async function analyzeSql(
  sql: string,
  options: {
    dialect?: Dialect;
    path?: string;
    rules?: Rule[];
    ruleSettings?: Record<string, RuleSetting>;
  } = {},
): Promise<Finding[]> {
  const file: MigrationFile = {
    path: options.path ?? "input.sql",
    absolutePath: options.path ?? "input.sql",
    version: "0",
    name: options.path ?? "input.sql",
    content: sql,
    isDown: false,
  };
  const empty = new SchemaModel(); // source "empty": unknown-reference checks are skipped
  const { findings } = await analyzeMigrations({
    dialect: options.dialect ?? "postgres",
    migrations: [file],
    rules: options.rules,
    ruleSettings: options.ruleSettings,
    databaseSchema: empty,
  });
  return findings;
}
