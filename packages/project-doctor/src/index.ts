export { diagnose, shouldFail, loadPlugins, type DiagnoseOptions } from "./core/diagnose.js";
export {
  ProjectContext,
  stripJsonComments,
  type PackageJson,
  type ContextOptions,
} from "./core/context.js";
export { detect, detectPackageManager } from "./core/detect.js";
export { computeScore, gradeFor, WEIGHTS, MAX_OCCURRENCES } from "./core/score.js";
export {
  planFixes,
  applyFixes,
  previewChange,
  lineDiff,
  type PlannedFix,
  type ApplyResult,
} from "./core/fix.js";
export { loadConfig, configSchema, type DoctorConfig } from "./core/config.js";
export { checkToolchain, type ToolCheck } from "./core/toolchain.js";
export { builtinAnalyzers } from "./analyzers/index.js";
export { parseEnvKeys } from "./analyzers/helpers.js";
export { SECRET_PATTERNS } from "./analyzers/security.js";
export {
  formatPretty,
  formatJson,
  formatMarkdown,
  formatHtml,
  type ReportFormat,
} from "./reporters/index.js";
export * from "./core/types.js";
