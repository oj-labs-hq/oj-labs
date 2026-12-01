import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { stripJsonComments } from "../core/context.js";
import type { Analyzer, Diagnostic } from "../core/types.js";

interface TsConfig {
  extends?: string | string[];
  compilerOptions?: Record<string, unknown>;
}

export const typescriptAnalyzer: Analyzer = {
  id: "typescript",
  name: "TypeScript configuration",
  categories: ["typescript"],
  appliesTo: (ctx) => ctx.detection.languages.includes("TypeScript"),
  run(ctx) {
    const out: Diagnostic[] = [];
    if (!ctx.exists("tsconfig.json")) {
      out.push({
        id: "PD-TS-001",
        category: "typescript",
        severity: "error",
        title: "No tsconfig.json",
        message:
          "TypeScript is used but there is no tsconfig.json, so editors and tsc fall back to loose defaults.",
        remediation: "Run `npx tsc --init` and enable `strict`.",
      });
      return out;
    }
    if (!ctx.hasDependency("typescript") && ctx.exists("package.json")) {
      out.push({
        id: "PD-TS-005",
        category: "typescript",
        severity: "warning",
        title: "typescript is not a dependency",
        message:
          "tsconfig.json exists but `typescript` is not declared, so builds rely on a global install.",
        file: "package.json",
        remediation: "Add typescript to devDependencies to pin the compiler version.",
      });
    }
    const { value, error } = ctx.readJson<TsConfig>("tsconfig.json");
    if (error || !value) {
      out.push({
        id: "PD-TS-003",
        category: "typescript",
        severity: "error",
        title: "tsconfig.json is invalid",
        message: `tsconfig.json could not be parsed${error ? `: ${error}` : ""}.`,
        file: "tsconfig.json",
        remediation: "Fix the syntax error.",
      });
      return out;
    }

    // Resolve the `extends` chain to compute the effective `strict` setting.
    let strict: unknown = value.compilerOptions?.strict;
    const chain = Array.isArray(value.extends)
      ? value.extends
      : value.extends
        ? [value.extends]
        : [];
    for (const ext of chain) {
      let resolved: string | undefined;
      if (ext.startsWith(".")) {
        resolved = join(dirname("tsconfig.json"), ext.endsWith(".json") ? ext : `${ext}.json`)
          .split("\\")
          .join("/");
        if (!ctx.exists(resolved)) {
          out.push({
            id: "PD-TS-004",
            category: "typescript",
            severity: "error",
            title: "tsconfig extends a missing file",
            message: `tsconfig.json extends "${ext}", which does not exist.`,
            file: "tsconfig.json",
            remediation: "Fix the path or restore the base configuration.",
          });
          continue;
        }
        const base = ctx.readJson<TsConfig>(resolved).value;
        if (strict === undefined) strict = base?.compilerOptions?.strict;
      } else {
        try {
          // Shared configs like @tsconfig/node20 resolve from the project's node_modules.
          const req = createRequire(join(ctx.root, "package.json"));
          const path = req.resolve(ext.endsWith(".json") ? ext : `${ext}`);
          const base = JSON.parse(stripJsonComments(readFileSync(path, "utf8"))) as TsConfig;
          if (strict === undefined) strict = base.compilerOptions?.strict;
        } catch {
          // Unresolvable package configs are reported by tsc itself; do not guess.
        }
      }
    }

    if (strict !== true) {
      const text = ctx.readText("tsconfig.json") ?? "";
      const hasCompilerOptions = /"compilerOptions"\s*:\s*\{/.test(text);
      out.push({
        id: "PD-TS-002",
        category: "typescript",
        severity: "warning",
        title: "Strict mode is off",
        message: "`strict` is not enabled; null-safety and many type errors go unchecked.",
        file: "tsconfig.json",
        remediation:
          'Enable "strict": true and fix the resulting errors (incrementally with // @ts-expect-error if needed).',
        fix:
          hasCompilerOptions && strict === undefined
            ? {
                description: 'Add "strict": true to compilerOptions (may surface new type errors)',
                safe: false,
                changes: [
                  {
                    path: "tsconfig.json",
                    kind: "modify",
                    content: text.replace(
                      /("compilerOptions"\s*:\s*\{)/,
                      '$1\n    "strict": true,',
                    ),
                  },
                ],
              }
            : undefined,
      });
    }
    return out;
  },
};
