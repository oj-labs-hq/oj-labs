// Release gate: every publishable package must have the metadata, files and build output
// it claims in package.json. Run after `pnpm build`.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const packages = ["permissionkit", "migrateguard", "project-doctor", "webhooklab", "queuelens"];
const problems = [];

const collectTargets = (exp, out = []) => {
  if (typeof exp === "string") out.push(exp);
  else if (exp && typeof exp === "object")
    for (const v of Object.values(exp)) collectTargets(v, out);
  return out;
};

for (const name of packages) {
  const dir = join(root, "packages", name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const fail = (msg) => problems.push(`${pkg.name}: ${msg}`);
  for (const field of [
    "name",
    "version",
    "description",
    "license",
    "author",
    "repository",
    "exports",
    "types",
  ]) {
    if (!pkg[field]) fail(`missing "${field}"`);
  }
  if (pkg.private) fail("is marked private");
  if (pkg.publishConfig?.access !== "public")
    fail('publishConfig.access must be "public" for a scoped package');
  for (const file of ["README.md", "LICENSE", "CHANGELOG.md"])
    if (!existsSync(join(dir, file))) fail(`missing ${file}`);
  for (const target of collectTargets(pkg.exports)) {
    if (target.endsWith("package.json")) continue;
    if (!existsSync(join(dir, target))) fail(`export target ${target} was not built`);
  }
  for (const bin of Object.values(pkg.bin ?? {})) {
    const path = join(dir, bin);
    if (!existsSync(path)) fail(`bin ${bin} was not built`);
    else if (!readFileSync(path, "utf8").startsWith("#!/usr/bin/env node"))
      fail(`bin ${bin} lacks a shebang`);
  }
  // Internal workspace packages are bundled; they must never appear as runtime dependencies.
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    if (dep.startsWith("@oj-labs/")) fail(`runtime dependency on internal package ${dep}`);
  }
}

if (problems.length) {
  console.error(`Package verification failed:\n${problems.map((p) => `  ✖ ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`✔ ${packages.length} packages verified.`);
