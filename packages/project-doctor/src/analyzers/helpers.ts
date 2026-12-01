import { builtinModules } from "node:module";
import type { ProjectContext } from "../core/context.js";

export const SOURCE_EXT = /\.(c|m)?(j|t)sx?$|\.vue$|\.svelte$|\.astro$/;
export const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);

/** Directories (other than the root) that contain their own package.json: workspace packages. */
export function nestedPackageRoots(ctx: ProjectContext): string[] {
  return ctx
    .files()
    .filter((f) => f.path.endsWith("/package.json"))
    .map((f) => f.path.slice(0, -"package.json".length));
}

/** Source files that belong to the root package (not to nested workspace packages). */
export function rootSourceFiles(ctx: ProjectContext, ext: RegExp = SOURCE_EXT): string[] {
  const nested = nestedPackageRoots(ctx);
  return ctx
    .files()
    .filter((f) => ext.test(f.path) && !f.path.endsWith(".d.ts") && f.size < 512_000)
    .filter((f) => !nested.some((n) => f.path.startsWith(n)))
    .map((f) => f.path);
}

/** 1-based line number of a character offset. */
export function lineOf(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export interface EnvEntry {
  key: string;
  /** Whether a non-empty value is present. The value itself is never retained. */
  hasValue: boolean;
  line: number;
}

/** Parses dotenv syntax. Values are inspected only for emptiness and never stored. */
export function parseEnvKeys(text: string): EnvEntry[] {
  const entries: EnvEntry[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) return;
    let value = m[2]!.trim();
    if (!/^["']/.test(value)) value = value.replace(/\s+#.*$/, "");
    value = value.replace(/^(["'])(.*)\1$/, "$2");
    entries.push({ key: m[1]!, hasValue: value.length > 0, line: i + 1 });
  });
  return entries;
}

export function packageNameOf(specifier: string): string | undefined {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    (/^[a-z]+:/i.test(specifier) && !specifier.startsWith("node:"))
  )
    return undefined;
  if (specifier.startsWith("node:")) return specifier;
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined;
  return parts[0];
}
