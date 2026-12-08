import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Detection } from "./types.js";

export interface PackageJson {
  name?: string;
  version?: string;
  private?: boolean;
  type?: string;
  main?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  engines?: Record<string, string>;
  packageManager?: string;
  workspaces?: unknown;
}

export interface IndexedFile {
  /** Relative, forward-slash path. */
  path: string;
  size: number;
}

/** Directories never worth scanning: dependencies, build output, caches, VCS internals. */
export const DEFAULT_IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".turbo",
  ".vercel",
  ".cache",
  "coverage",
  "vendor",
  "venv",
  ".venv",
  "env",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  "target",
  ".idea",
  ".gradle",
  "bower_components",
  ".terraform",
]);

export interface ContextOptions {
  root: string;
  ignore?: string[];
  /** Hard cap on files indexed so huge repositories cannot exhaust memory. */
  maxFiles?: number;
  online?: boolean;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

const toPosix = (p: string) => p.split(sep).join("/");

function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++;
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else re += /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
  }
  return new RegExp(`^${re}$`);
}

/**
 * Everything an analyzer needs, computed lazily and cached: one bounded directory walk,
 * memoised file reads, and parsed package.json. Analyzers never touch the filesystem directly,
 * which keeps scans fast and makes them easy to test with fixture directories.
 */
export class ProjectContext {
  readonly root: string;
  readonly online: boolean;
  readonly fetch: typeof fetch;
  readonly env: NodeJS.ProcessEnv;
  private readonly maxFiles: number;
  private readonly ignore: RegExp[];
  private fileIndex?: IndexedFile[];
  private truncated = false;
  private readonly textCache = new Map<string, string | undefined>();
  private gitTracked?: Set<string> | null;
  detection!: Detection;

  constructor(options: ContextOptions) {
    this.root = options.root;
    this.online = options.online ?? false;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.env = options.env ?? process.env;
    this.maxFiles = options.maxFiles ?? 25_000;
    this.ignore = (options.ignore ?? []).map(globToRegExp);
  }

  /** Bounded, breadth-first walk of the project. */
  files(): IndexedFile[] {
    if (this.fileIndex) return this.fileIndex;
    const out: IndexedFile[] = [];
    const queue = [this.root];
    while (queue.length > 0 && out.length < this.maxFiles) {
      const dir = queue.shift()!;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue; // unreadable directory (permissions): skip rather than abort the scan
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        const abs = join(dir, e.name);
        const rel = toPosix(relative(this.root, abs));
        if (this.ignore.some((r) => r.test(rel))) continue;
        if (e.isDirectory()) {
          if (!DEFAULT_IGNORED_DIRS.has(e.name)) queue.push(abs);
        } else if (e.isFile()) {
          let size: number;
          try {
            size = statSync(abs).size;
          } catch {
            continue;
          }
          out.push({ path: rel, size });
          if (out.length >= this.maxFiles) {
            this.truncated = true;
            break;
          }
        }
      }
    }
    this.fileIndex = out;
    return out;
  }

  get scanTruncated(): boolean {
    this.files();
    return this.truncated;
  }

  exists(path: string): boolean {
    return existsSync(join(this.root, path));
  }

  /** Reads a UTF-8 text file (cached). Returns undefined for missing, binary or huge files. */
  readText(path: string, maxBytes = 1_000_000): string | undefined {
    if (this.textCache.has(path)) return this.textCache.get(path);
    let value: string | undefined;
    try {
      const abs = join(this.root, path);
      const st = statSync(abs);
      if (st.isFile() && st.size <= maxBytes) {
        const buf = readFileSync(abs);
        // A NUL byte in the first 8KB is a reliable binary signal.
        value = buf.subarray(0, 8192).includes(0) ? undefined : buf.toString("utf8");
      }
    } catch {
      value = undefined;
    }
    this.textCache.set(path, value);
    return value;
  }

  readJson<T = unknown>(path: string): { value?: T; error?: string } {
    const text = this.readText(path);
    if (text === undefined) return {};
    try {
      return { value: JSON.parse(stripJsonComments(text)) as T };
    } catch (err) {
      return { error: (err as Error).message };
    }
  }

  private pkgCache?: { value?: PackageJson; error?: string };
  get packageJson(): PackageJson | undefined {
    this.pkgCache ??= this.readJson<PackageJson>("package.json");
    return this.pkgCache.value;
  }
  get packageJsonError(): string | undefined {
    void this.packageJson;
    return this.pkgCache?.error;
  }

  allDependencies(): Record<string, string> {
    const p = this.packageJson;
    return {
      ...p?.dependencies,
      ...p?.devDependencies,
      ...p?.peerDependencies,
      ...p?.optionalDependencies,
    };
  }

  hasDependency(name: string): boolean {
    return name in this.allDependencies();
  }

  /** Files tracked by git, or null when this is not a git repository / git is unavailable. */
  trackedFiles(): Set<string> | null {
    if (this.gitTracked !== undefined) return this.gitTracked;
    try {
      const out = execFileSync("git", ["ls-files", "-z"], {
        cwd: this.root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 64 * 1024 * 1024,
      });
      this.gitTracked = new Set(out.split("\0").filter(Boolean));
    } catch {
      this.gitTracked = null;
    }
    return this.gitTracked;
  }

  isGitRepo(): boolean {
    return this.trackedFiles() !== null;
  }

  /** Whether git would ignore the path (respects every .gitignore and global excludes). */
  isGitIgnored(path: string): boolean | undefined {
    if (!this.isGitRepo()) return undefined;
    try {
      execFileSync("git", ["check-ignore", "-q", "--no-index", path], {
        cwd: this.root,
        stdio: "ignore",
      });
      return true;
    } catch (err) {
      return (err as { status?: number }).status === 1 ? false : undefined;
    }
  }
}

/** Removes // and /* *\/ comments and trailing commas (tsconfig/JSONC) without touching strings. */
export function stripJsonComments(input: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    const next = input[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i++;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < input.length && input[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i++;
      i++;
    } else out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}
