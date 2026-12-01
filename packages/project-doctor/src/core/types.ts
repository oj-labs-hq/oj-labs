import type { ProjectContext } from "./context.js";

export type Severity = "error" | "warning" | "info";

export type Category =
  | "structure"
  | "dependencies"
  | "scripts"
  | "environment"
  | "typescript"
  | "linting"
  | "git"
  | "docker"
  | "ci"
  | "security"
  | "build"
  | "deployment";

export const CATEGORIES: Array<{ id: Category; label: string }> = [
  { id: "structure", label: "Structure" },
  { id: "dependencies", label: "Dependencies" },
  { id: "scripts", label: "Scripts" },
  { id: "environment", label: "Environment" },
  { id: "typescript", label: "TypeScript" },
  { id: "linting", label: "Linting" },
  { id: "git", label: "Git" },
  { id: "docker", label: "Docker" },
  { id: "ci", label: "CI/CD" },
  { id: "security", label: "Security" },
  { id: "build", label: "Build" },
  { id: "deployment", label: "Deployment" },
];

export interface FileChange {
  path: string;
  /** `create` fails if the file exists; `modify` replaces content; `append` adds to the end. */
  kind: "create" | "modify" | "append";
  content: string;
}

export interface Fix {
  description: string;
  /**
   * Safe fixes only add files or append clearly-scoped lines (e.g. .gitignore entries).
   * Unsafe fixes change behaviour (e.g. enabling TypeScript strict mode) and are only
   * applied with --unsafe after explicit confirmation.
   */
  safe: boolean;
  changes: FileChange[];
}

export interface Diagnostic {
  /** Stable rule id, e.g. PD-ENV-001. */
  id: string;
  category: Category;
  severity: Severity;
  title: string;
  message: string;
  file?: string;
  line?: number;
  remediation: string;
  fix?: Fix;
}

export interface Analyzer {
  id: string;
  name: string;
  /** Categories this analyzer can report in; used to mark categories as checked vs skipped. */
  categories: Category[];
  appliesTo(ctx: ProjectContext): boolean;
  run(ctx: ProjectContext): Promise<Diagnostic[]> | Diagnostic[];
}

export type CategoryStatus = "pass" | "warning" | "fail" | "skipped";

export interface CategoryResult {
  id: Category;
  label: string;
  status: CategoryStatus;
  errors: number;
  warnings: number;
  infos: number;
}

export interface Detection {
  name: string;
  languages: string[];
  frameworks: string[];
  packageManager?: string;
  databases: string[];
  tools: string[];
  /** The headline framework, e.g. "Next.js". */
  primary?: string;
}

export interface Report {
  tool: "project-doctor";
  schemaVersion: 1;
  version: string;
  root: string;
  generatedAt: string;
  detection: Detection;
  score: number;
  grade: "A" | "B" | "C" | "D" | "F";
  categories: CategoryResult[];
  diagnostics: Diagnostic[];
  summary: Record<Severity, number>;
  stats: { filesScanned: number; durationMs: number; analyzers: string[]; online: boolean };
}
