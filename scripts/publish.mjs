// Publishes the tools to npm with `npm publish`, which is what npm Trusted Publishing (OIDC)
// supports directly. Versions already on npm are skipped, so re-running is safe.
//   node scripts/publish.mjs            publish (in the Release workflow)
//   DRY_RUN=1 node scripts/publish.mjs  pack and run `npm publish --dry-run`
// Run after `pnpm build`. Creates a git tag `<name>@<version>` for each version it publishes.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const packages = ["permissionkit", "migrateguard", "project-doctor", "webhooklab", "queuelens"];
const dryRun = Boolean(process.env.DRY_RUN);
const shell = process.platform === "win32";
const run = (cmd, args, cwd = root) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], shell });

const isPublished = (name, version) => {
  try {
    const out = execFileSync("npm", ["view", `${name}@${version}`, "version"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      shell,
    });
    return out.trim() !== "";
  } catch {
    return false; // npm view exits non-zero (E404) when the version does not exist
  }
};

const published = [];
for (const dir of packages) {
  const cwd = join(root, "packages", dir);
  const { name, version } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  if (isPublished(name, version)) {
    console.log(`- ${name}@${version} is already on npm; skipping`);
    continue;
  }
  // pnpm pack rewrites workspace: dependency ranges to real versions.
  const out = mkdtempSync(join(tmpdir(), "oj-pack-"));
  run("pnpm", ["pack", "--pack-destination", out], cwd);
  const tarball = join(
    out,
    readdirSync(out).find((f) => f.endsWith(".tgz")),
  );
  console.log(`> npm publish ${name}@${version}${dryRun ? " (dry run)" : ""}`);
  run("npm", ["publish", tarball, "--access", "public", ...(dryRun ? ["--dry-run"] : [])]);
  published.push(`${name}@${version}`);
}

if (!dryRun) for (const tag of published) run("git", ["tag", tag]);
console.log(
  published.length
    ? `Published ${published.length}: ${published.join(", ")}`
    : "Nothing to publish.",
);
