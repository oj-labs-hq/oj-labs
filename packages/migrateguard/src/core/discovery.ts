import { readFile } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";
import { glob } from "tinyglobby";
import type { MigrationFile } from "./types.js";
import { compareVersions } from "./versions.js";

export { compareVersions };

const toPosix = (p: string) => p.split("\\").join("/");

/**
 * Extracts a sortable version from common migration naming schemes:
 *   20240101120000_add_users.sql      (timestamp: Knex, Prisma dirs, Supabase, golang-migrate)
 *   2024_01_01_120000_add_users.sql   (Laravel)
 *   V1_2__add_users.sql               (Flyway → "1.2")
 *   0003_add_users.sql                (sequential)
 * Prisma stores `migration.sql` inside a versioned directory, so the parent name is used.
 */
export function extractVersion(filePath: string): string {
  const file = basename(filePath);
  const source = /^(up|down|migration)(\.[a-z]+)?\.sql$/i.test(file)
    ? basename(dirname(filePath))
    : file;
  const flyway = /^[VUR](\d+(?:[._]\d+)*)__/i.exec(source);
  if (flyway) return flyway[1]!.replace(/_/g, ".");
  const laravel = /^(\d{4})_(\d{2})_(\d{2})_(\d{6})/.exec(source);
  if (laravel) return laravel.slice(1).join("");
  const leading = /^(\d+)/.exec(source);
  return leading ? leading[1]! : source.replace(/\.sql$/i, "");
}

export function isDownMigration(filePath: string): boolean {
  const file = basename(filePath).toLowerCase();
  return (
    /(^|[._-])down\.sql$/.test(file) ||
    /^u\d+(?:[._]\d+)*__/.test(file) ||
    file.endsWith(".rollback.sql")
  );
}

export interface DiscoverOptions {
  cwd: string;
  patterns: string[];
  ignore?: string[];
  includeDown?: boolean;
}

export async function discoverMigrations(options: DiscoverOptions): Promise<MigrationFile[]> {
  const paths = await glob(options.patterns, {
    cwd: options.cwd,
    ignore: ["**/node_modules/**", ...(options.ignore ?? [])],
    absolute: true,
    onlyFiles: true,
  });
  const files: MigrationFile[] = [];
  for (const absolutePath of paths) {
    const isDown = isDownMigration(absolutePath);
    if (isDown && !options.includeDown) continue;
    files.push({
      path: toPosix(relative(options.cwd, absolutePath)),
      absolutePath,
      version: extractVersion(absolutePath),
      name: basename(absolutePath),
      content: await readFile(absolutePath, "utf8"),
      isDown,
    });
  }
  return files.sort(
    (a, b) => compareVersions(a.version, b.version) || a.path.localeCompare(b.path),
  );
}

export async function readMigrationFile(cwd: string, file: string): Promise<MigrationFile> {
  const absolutePath = resolve(cwd, file);
  return {
    path: toPosix(relative(cwd, absolutePath)),
    absolutePath,
    version: extractVersion(absolutePath),
    name: basename(absolutePath),
    content: await readFile(absolutePath, "utf8"),
    isDown: isDownMigration(absolutePath),
  };
}
