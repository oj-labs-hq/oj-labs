import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { OJError } from "@oj-labs/shared";
import { builtinRules } from "../rules/builtin.js";
import type { Rule } from "./types.js";

/** Identity helper that gives custom rule files full type checking. */
export function defineRule(rule: Rule): Rule {
  return rule;
}

const SEVERITIES = new Set(["critical", "error", "warning", "info"]);

export function validateRule(value: unknown, source: string): Rule {
  const r = value as Partial<Rule> | undefined;
  const problems: string[] = [];
  if (!r || typeof r !== "object") problems.push("export is not an object");
  else {
    if (typeof r.id !== "string" || !/^[A-Z][A-Z0-9_-]{1,31}$/.test(r.id))
      problems.push("`id` must be upper-case, e.g. ACME001");
    if (typeof r.id === "string" && builtinRules.some((b) => b.id === r.id))
      problems.push(`\`id\` ${r.id} collides with a built-in rule`);
    if (typeof r.name !== "string" || !/^[a-z0-9-]+$/.test(r.name))
      problems.push("`name` must be kebab-case");
    if (typeof r.title !== "string") problems.push("`title` is required");
    if (!SEVERITIES.has(r.severity as string))
      problems.push("`severity` must be critical, error, warning or info");
    if (r.confidence !== "confirmed" && r.confidence !== "heuristic")
      problems.push("`confidence` must be confirmed or heuristic");
    if (typeof r.check !== "function") problems.push("`check` must be a function");
  }
  if (problems.length) {
    throw new OJError(
      "MG_CUSTOM_RULE_INVALID",
      `Invalid custom rule in ${source}: ${problems.join("; ")}.`,
      {
        hint: "Export a rule created with defineRule() from @oj-labs/migrateguard.",
      },
    );
  }
  const rule = r as Rule;
  return {
    ...rule,
    explanation: rule.explanation ?? "",
    impact: rule.impact ?? "",
    remediation: rule.remediation ?? "",
  };
}

/**
 * Loads custom rules from JavaScript modules. A module may export a single rule as default,
 * or an array of rules as default / `rules`.
 */
export async function loadCustomRules(paths: string[], cwd: string): Promise<Rule[]> {
  const rules: Rule[] = [];
  for (const p of paths) {
    const abs = resolve(cwd, p);
    let mod: Record<string, unknown>;
    try {
      mod = (await import(pathToFileURL(abs).href)) as Record<string, unknown>;
    } catch (err) {
      throw new OJError(
        "MG_CUSTOM_RULE_LOAD_FAILED",
        `Could not load custom rule module ${p}: ${(err as Error).message}`,
      );
    }
    const exported = mod.default ?? mod.rules ?? mod.rule;
    const list = Array.isArray(exported) ? exported : [exported];
    for (const item of list) rules.push(validateRule(item, p));
  }
  const ids = new Set<string>();
  for (const r of rules) {
    if (ids.has(r.id))
      throw new OJError("MG_CUSTOM_RULE_INVALID", `Duplicate custom rule id ${r.id}.`);
    ids.add(r.id);
  }
  return rules;
}
