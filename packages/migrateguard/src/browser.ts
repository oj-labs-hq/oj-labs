/**
 * Browser-safe entry point: the SQL parser, rules and analyser without filesystem, git or
 * database code. Used by the OJ Labs playground and suitable for editor integrations.
 */
export {
  analyzeSql,
  analyzeMigrations,
  parseMigration,
  statusFor,
  summarize,
} from "./core/analyzer.js";
export { SchemaModel } from "./core/schema.js";
export { builtinRules, crossFileRules } from "./rules/builtin.js";
export { tokenize } from "./sql/lexer.js";
export { splitStatements } from "./sql/splitter.js";
export type { AnalysisResult, Dialect, Finding, Rule, Severity } from "./core/types.js";
export type { Statement } from "./sql/ast.js";
