import semver from "semver";
import type { Analyzer, Diagnostic } from "../core/types.js";

const FLAT = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
];
const LEGACY = [
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
];
const FORMATTERS = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  "prettier.config.js",
  "prettier.config.mjs",
  "prettier.config.cjs",
  "biome.json",
  "biome.jsonc",
  "dprint.json",
];

export const lintingAnalyzer: Analyzer = {
  id: "linting",
  name: "Linting and formatting",
  categories: ["linting"],
  appliesTo: (ctx) => ctx.exists("package.json"),
  run(ctx) {
    const out: Diagnostic[] = [];
    const pkg = ctx.packageJson as Record<string, unknown> | undefined;
    const flat = FLAT.find((f) => ctx.exists(f));
    const legacy =
      LEGACY.find((f) => ctx.exists(f)) ??
      (pkg?.eslintConfig ? "package.json#eslintConfig" : undefined);
    const usesBiome = ctx.exists("biome.json") || ctx.exists("biome.jsonc");
    const eslintRange = ctx.allDependencies().eslint;

    if (!flat && !legacy && !usesBiome && !ctx.hasDependency("next")) {
      out.push({
        id: "PD-LINT-001",
        category: "linting",
        severity: "warning",
        title: "No linter configured",
        message: "No ESLint (or Biome) configuration was found.",
        remediation: "Add ESLint with a flat config (`npm init @eslint/config@latest`) or Biome.",
      });
    }
    if (legacy && eslintRange) {
      const min = semver.minVersion(eslintRange.replace(/^workspace:/, ""));
      if (min && semver.gte(min, "9.0.0") && !flat) {
        out.push({
          id: "PD-LINT-002",
          category: "linting",
          severity: "warning",
          title: "Legacy ESLint config with ESLint 9+",
          message: `${legacy} uses the eslintrc format, which ESLint ${min.major} ignores by default.`,
          file: legacy.split("#")[0],
          remediation: "Migrate to eslint.config.js (`npx @eslint/migrate-config .eslintrc.json`).",
        });
      }
    }
    if ((flat || legacy) && !eslintRange) {
      out.push({
        id: "PD-LINT-004",
        category: "linting",
        severity: "warning",
        title: "ESLint config without ESLint",
        message: "An ESLint configuration exists but eslint is not a dependency.",
        file: flat ?? legacy?.split("#")[0],
        remediation: "Add eslint to devDependencies so everyone runs the same version.",
      });
    }
    if (!FORMATTERS.some((f) => ctx.exists(f)) && !pkg?.prettier) {
      out.push({
        id: "PD-LINT-003",
        category: "linting",
        severity: "info",
        title: "No formatter configured",
        message: "No Prettier, Biome or dprint configuration found.",
        remediation: "Adopt a formatter to keep diffs focused on behaviour.",
      });
    }
    return out;
  },
};
