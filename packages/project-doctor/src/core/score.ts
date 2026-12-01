import {
  CATEGORIES,
  type Category,
  type CategoryResult,
  type Diagnostic,
  type Report,
  type Severity,
} from "./types.js";

/**
 * Health score — fully deterministic and documented:
 *
 *   score = max(0, 100 − Σ deductions)
 *   deduction per diagnostic: error = 10, warning = 3, info = 0
 *   each rule id contributes at most MAX_OCCURRENCES diagnostics
 *
 * The per-rule cap stops one noisy rule (e.g. 40 undocumented variables) from drowning out
 * everything else, while still rewarding fixing each distinct problem.
 */
export const WEIGHTS: Record<Severity, number> = { error: 10, warning: 3, info: 0 };
export const MAX_OCCURRENCES = 3;

export function computeScore(diagnostics: Diagnostic[]): number {
  const counted = new Map<string, number>();
  let deductions = 0;
  for (const d of diagnostics) {
    const n = counted.get(d.id) ?? 0;
    if (n >= MAX_OCCURRENCES) continue;
    counted.set(d.id, n + 1);
    deductions += WEIGHTS[d.severity];
  }
  return Math.max(0, 100 - deductions);
}

export function gradeFor(score: number): Report["grade"] {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}

export function categoryResults(
  diagnostics: Diagnostic[],
  checked: Set<Category>,
): CategoryResult[] {
  return CATEGORIES.map(({ id, label }) => {
    const ds = diagnostics.filter((d) => d.category === id);
    const errors = ds.filter((d) => d.severity === "error").length;
    const warnings = ds.filter((d) => d.severity === "warning").length;
    const infos = ds.filter((d) => d.severity === "info").length;
    const status =
      !checked.has(id) && ds.length === 0
        ? "skipped"
        : errors
          ? "fail"
          : warnings
            ? "warning"
            : "pass";
    return { id, label, status, errors, warnings, infos };
  });
}
