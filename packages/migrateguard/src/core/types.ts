import type { Statement } from "../sql/ast.js";
import type { SchemaModel } from "./schema.js";

export type Dialect = "postgres" | "mysql" | "sqlite";

export type Severity = "critical" | "error" | "warning" | "info";

/**
 * `confirmed`: the statement certainly has the described effect (e.g. DROP COLUMN deletes data).
 * `heuristic`: the problem depends on facts MigrateGuard cannot fully know (table size, traffic,
 * deploy order) and needs human judgement.
 */
export type Confidence = "confirmed" | "heuristic";

export const SEVERITY_ORDER: Record<Severity, number> = {
  info: 0,
  warning: 1,
  error: 2,
  critical: 3,
};

export interface MigrationFile {
  /** Path relative to the project root, always with forward slashes. */
  path: string;
  absolutePath: string;
  /** Version extracted from the file or directory name, used for ordering. */
  version: string;
  name: string;
  content: string;
  /** Down/rollback migrations are expected to be destructive and are skipped by default. */
  isDown: boolean;
}

export interface ParsedStatement {
  ast: Statement;
  text: string;
}

export interface ParsedMigration {
  file: MigrationFile;
  statements: ParsedStatement[];
  syntaxErrors: Array<{ message: string; line: number; column: number }>;
}

export interface Finding {
  ruleId: string;
  severity: Severity;
  confidence: Confidence;
  title: string;
  message: string;
  explanation: string;
  impact: string;
  remediation: string;
  docsUrl: string;
  file: string;
  line?: number;
  endLine?: number;
  /** A short excerpt of the offending statement. */
  snippet?: string;
}

export interface FindingInput {
  message?: string;
  severity?: Severity;
  confidence?: Confidence;
  line?: number;
  endLine?: number;
  snippet?: string;
  /** Override the rule's generic remediation with a statement-specific suggestion. */
  remediation?: string;
}

export interface RuleContext {
  dialect: Dialect;
  migration: ParsedMigration;
  /** Schema state before this migration ran. Read-only. */
  schemaBefore: SchemaModel;
  /** Tables created earlier in the same migration file (empty, so locking is not a concern). */
  isNewTable(table: string, beforeLine: number): boolean;
  /** True when the table is known to be small (from database statistics). */
  isSmallTable(table: string): boolean;
  /** Major version of the database server when known (e.g. 16 for PostgreSQL 16). */
  serverVersion?: number;
  report(statement: ParsedStatement | undefined, input?: FindingInput): void;
}

export interface Rule {
  id: string;
  /** kebab-case name, usable in config instead of the id. */
  name: string;
  title: string;
  severity: Severity;
  confidence: Confidence;
  dialects?: Dialect[];
  explanation: string;
  impact: string;
  remediation: string;
  check(ctx: RuleContext): void | Promise<void>;
}

export type RuleSetting = Severity | "off";

export type ResultStatus = "pass" | "review" | "fail";

export interface AnalysisResult {
  status: ResultStatus;
  failOn: Severity;
  dialect: Dialect;
  migrationsAnalyzed: string[];
  migrationsSkipped: string[];
  findings: Finding[];
  summary: Record<Severity, number>;
  database?: {
    connected: boolean;
    serverVersion?: string;
    appliedMigrations?: number;
    historyTable?: string;
  };
  durationMs: number;
}
