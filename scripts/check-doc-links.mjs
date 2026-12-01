// Verifies that relative links in Markdown files (README, docs site, package READMEs) point to
// files that exist, and that image references resolve. External URLs are not fetched.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const skip = new Set([
  "node_modules",
  "dist",
  ".git",
  ".turbo",
  "cache",
  ".vitepress/dist",
  "fixtures",
]);

function* markdown(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* markdown(p);
    else if (e.name.endsWith(".md")) yield p;
  }
}

const broken = [];
let checked = 0;
for (const file of markdown(root)) {
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
  const isDocsSite = relative(root, file).startsWith(join("apps", "docs"));
  for (const m of text.matchAll(
    /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<img[^>]+src="([^"]+)"/g,
  )) {
    const target = (m[1] ?? m[2]).split("#")[0];
    if (!target || /^(https?:|mailto:|data:)/.test(target)) continue;
    checked++;
    let abs;
    if (target.startsWith("/")) {
      // VitePress absolute links resolve against the docs root (and its public dir).
      const docsRoot = join(root, "apps", "docs");
      const candidates = isDocsSite
        ? [join(docsRoot, target), join(docsRoot, "public", target)]
        : [join(root, target)];
      abs =
        candidates.find(
          (c) => existsSync(c) || existsSync(`${c}.md`) || existsSync(join(c, "index.md")),
        ) ?? candidates[0];
    } else abs = resolve(dirname(file), target);
    const ok =
      existsSync(abs) ||
      (isDocsSite &&
        (existsSync(`${abs}.md`) ||
          existsSync(join(abs, "index.md")) ||
          existsSync(abs.replace(/\.html$/, ".md"))));
    if (!ok) {
      broken.push(`${relative(root, file)} → ${target}`);
    }
  }
}

if (broken.length) {
  console.error(`Broken links (${broken.length}):\n${broken.map((b) => `  ✖ ${b}`).join("\n")}`);
  process.exit(1);
}
console.log(`✔ ${checked} relative links checked.`);
