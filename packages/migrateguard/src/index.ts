export {
  analyzeSql,
  analyzeMigrations,
  parseMigration,
  parseSuppressions,
  statusFor,
  summarize,
  isApplied,
  docsUrlFor,
} from "./core/analyzer.js";
export type { AnalyzeOptions, AnalyzeOutput } from "./core/analyzer.js";
export { runCheck, type CheckOptions, type CheckOutput } from "./core/check.js";
export {
  loadConfig,
  parseConfig,
  resolveEnvironment,
  configSchema,
  type MigrateGuardConfig,
  type ConfigInput,
} from "./core/config.js";
export {
  discoverMigrations,
  extractVersion,
  compareVersions,
  isDownMigration,
} from "./core/discovery.js";
export { defineRule, loadCustomRules } from "./core/custom-rules.js";
export { compareSchemas, type SchemaDiff, type SchemaDifference } from "./core/diff.js";
export {
  SchemaModel,
  type TableModel,
  type ColumnModel,
  type IndexModel,
  type ForeignKeyModel,
} from "./core/schema.js";
export type {
  AnalysisResult,
  Confidence,
  Dialect,
  Finding,
  FindingInput,
  MigrationFile,
  ParsedMigration,
  ParsedStatement,
  ResultStatus,
  Rule,
  RuleContext,
  RuleSetting,
  Severity,
} from "./core/types.js";
export type { Statement, AlterAction, ColumnDef } from "./sql/ast.js";
export { tokenize } from "./sql/lexer.js";
export { splitStatements } from "./sql/splitter.js";
export { builtinRules, crossFileRules } from "./rules/builtin.js";
export {
  formatPretty,
  formatJson,
  formatMarkdown,
  formatSarif,
  formatGithub,
  type ReportFormat,
} from "./reporters/index.js";
export * from "./adapters/index.js";
