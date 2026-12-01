// Removes build output and caches across the monorepo. Cross-platform (no rm -rf).
import { readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const targets = ["dist", "coverage", ".turbo", ".vitepress/cache", ".vitepress/dist"];
for (const group of ["packages", "apps", "examples"]) {
  const dir = join(root, group);
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) {
    for (const t of targets) rmSync(join(dir, name, t), { recursive: true, force: true });
  }
}
rmSync(join(root, ".turbo"), { recursive: true, force: true });
console.log("Cleaned build output.");
