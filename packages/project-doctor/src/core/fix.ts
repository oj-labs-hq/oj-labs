import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { OJError, type Colors } from "@oj-labs/shared";
import type { Diagnostic, FileChange, Fix } from "./types.js";

export interface PlannedFix extends Fix {
  ruleIds: string[];
}

/**
 * Collects fixes from diagnostics and merges ones that touch the same file the same way, so
 * five "append KEY= to .env.example" fixes become one change with five lines (deduplicated).
 */
export function planFixes(
  diagnostics: Diagnostic[],
  options: { includeUnsafe?: boolean } = {},
): PlannedFix[] {
  const plans: PlannedFix[] = [];
  const appends = new Map<string, PlannedFix>();
  const seenCreates = new Set<string>();
  for (const d of diagnostics) {
    const fix = d.fix;
    if (!fix || (!fix.safe && !options.includeUnsafe)) continue;
    if (fix.changes.length === 1 && fix.changes[0]!.kind === "append") {
      const change = fix.changes[0]!;
      const existing = appends.get(change.path);
      if (existing) {
        const target = existing.changes[0]!;
        const lines = new Set(target.content.split("\n"));
        const added = change.content.split("\n").filter((l) => l.trim() && !lines.has(l));
        if (added.length)
          target.content = `${target.content.replace(/\n?$/, "\n")}${added.join("\n")}\n`;
        existing.ruleIds.push(d.id);
        existing.description = `Update ${change.path} (${existing.ruleIds.length} fixes)`;
        continue;
      }
      const plan: PlannedFix = { ...fix, changes: [{ ...change }], ruleIds: [d.id] };
      appends.set(change.path, plan);
      plans.push(plan);
      continue;
    }
    const creates = fix.changes.filter((c) => c.kind === "create").map((c) => c.path);
    if (creates.some((p) => seenCreates.has(p))) continue;
    creates.forEach((p) => seenCreates.add(p));
    plans.push({ ...fix, changes: fix.changes.map((c) => ({ ...c })), ruleIds: [d.id] });
  }
  // A file being created and appended to in the same run: fold the append into the create.
  for (const plan of plans) {
    for (const c of plan.changes) {
      if (c.kind !== "create") continue;
      const append = appends.get(c.path);
      if (append && append !== plan) {
        c.content = `${c.content.replace(/\n?$/, "\n")}${append.changes[0]!.content}`;
        append.changes = [];
        plan.ruleIds.push(...append.ruleIds);
      }
    }
  }
  return plans.filter((p) => p.changes.length > 0);
}

function safePath(root: string, path: string): string {
  const abs = resolve(root, path);
  const rel = relative(root, abs);
  // Fix paths come from analyzers, but guard anyway: never write outside the project.
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || resolve(abs) === resolve(root)) {
    throw new OJError("PD_FIX_PATH", `Refusing to write outside the project: ${path}`);
  }
  return abs;
}

/** Result of applying a change: the content before and after, for previews and tests. */
export function previewChange(
  root: string,
  change: FileChange,
): { before: string | undefined; after: string } {
  const abs = safePath(root, change.path);
  const before = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  if (change.kind === "create") return { before, after: change.content };
  if (change.kind === "append") {
    const base = before ?? "";
    return { before, after: `${base}${base && !base.endsWith("\n") ? "\n" : ""}${change.content}` };
  }
  return { before, after: change.content };
}

/** Minimal line diff (LCS) for previews. Files here are small config files. */
export function lineDiff(
  before: string,
  after: string,
): Array<{ op: " " | "+" | "-"; line: string }> {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 4_000_000)
    return [
      ...a.map((line) => ({ op: "-" as const, line })),
      ...b.map((line) => ({ op: "+" as const, line })),
    ];
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: Array<{ op: " " | "+" | "-"; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: " ", line: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ op: "-", line: a[i++]! });
    else out.push({ op: "+", line: b[j++]! });
  }
  while (i < a.length) out.push({ op: "-", line: a[i++]! });
  while (j < b.length) out.push({ op: "+", line: b[j++]! });
  return out;
}

export function formatPlan(root: string, plans: PlannedFix[], c: Colors): string {
  const lines: string[] = [];
  plans.forEach((plan, idx) => {
    lines.push(
      `${c.bold(`${idx + 1}. ${plan.description}`)} ${plan.safe ? c.green("[safe]") : c.yellow("[changes behaviour]")} ${c.dim(plan.ruleIds.join(", "))}`,
    );
    for (const change of plan.changes) {
      const { before, after } = previewChange(root, change);
      lines.push(c.dim(`   ${change.kind === "create" ? "create" : "modify"} ${change.path}`));
      const diff = lineDiff(before ?? "", after).filter(
        (d, i, arr) =>
          d.op !== " " || arr.slice(Math.max(0, i - 2), i + 3).some((x) => x.op !== " "),
      );
      for (const d of diff.slice(0, 40)) {
        if (d.op === "+") lines.push(c.green(`   + ${d.line}`));
        else if (d.op === "-") lines.push(c.red(`   - ${d.line}`));
        else lines.push(c.dim(`     ${d.line}`));
      }
      if (diff.length > 40) lines.push(c.dim(`   … ${diff.length - 40} more line(s)`));
    }
    lines.push("");
  });
  return lines.join("\n");
}

export interface ApplyResult {
  applied: string[];
  backups: string[];
  backupDir?: string;
}

/**
 * Applies planned fixes. Existing files are copied to .project-doctor/backups/<timestamp>/
 * before modification; `create` never overwrites an existing file.
 */
export function applyFixes(root: string, plans: PlannedFix[], now = new Date()): ApplyResult {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const backupDir = join(root, ".project-doctor", "backups", stamp);
  const result: ApplyResult = { applied: [], backups: [] };
  for (const plan of plans) {
    for (const change of plan.changes) {
      const abs = safePath(root, change.path);
      const { before, after } = previewChange(root, change);
      if (change.kind === "create" && before !== undefined) {
        throw new OJError(
          "PD_FIX_CONFLICT",
          `${change.path} already exists; refusing to overwrite it.`,
        );
      }
      if (before !== undefined) {
        const backup = join(backupDir, change.path);
        mkdirSync(dirname(backup), { recursive: true });
        copyFileSync(abs, backup);
        result.backups.push(relative(root, backup).split(sep).join("/"));
        result.backupDir = relative(root, backupDir).split(sep).join("/");
      }
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, after);
      result.applied.push(change.path);
    }
  }
  return result;
}
