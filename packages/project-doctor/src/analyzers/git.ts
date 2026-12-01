import type { Analyzer, Diagnostic } from "../core/types.js";

/** Entries every .gitignore should have, chosen per detected ecosystem. */
function requiredIgnores(
  languages: string[],
  hasPackageJson: boolean,
): Array<{ entry: string; test: RegExp }> {
  const list: Array<{ entry: string; test: RegExp }> = [
    { entry: ".env", test: /^\/?\.env(\*|\.\*)?$|^\/?\.env\b/m },
  ];
  if (hasPackageJson) list.push({ entry: "node_modules/", test: /^\/?node_modules\/?\s*$/m });
  if (languages.includes("Python"))
    list.push(
      { entry: "__pycache__/", test: /__pycache__/m },
      { entry: ".venv/", test: /^\/?\.?venv\/?/m },
    );
  return list;
}

export const gitAnalyzer: Analyzer = {
  id: "git",
  name: "Git repository",
  categories: ["git"],
  appliesTo: () => true,
  run(ctx) {
    const out: Diagnostic[] = [];
    const tracked = ctx.trackedFiles();
    if (tracked === null) {
      out.push({
        id: "PD-GIT-001",
        category: "git",
        severity: "warning",
        title: "Not a git repository",
        message: "The project is not under version control (or git is not installed).",
        remediation: "Run `git init` and commit the project.",
      });
    }
    const required = requiredIgnores(ctx.detection.languages, ctx.exists("package.json"));
    const gitignore = ctx.readText(".gitignore");
    if (gitignore === undefined) {
      out.push({
        id: "PD-GIT-002",
        category: "git",
        severity: "error",
        title: "No .gitignore",
        message: "Without a .gitignore, dependencies, build output and secrets are easy to commit.",
        remediation: "Add a .gitignore.",
        fix: {
          description: "Create .gitignore with standard entries",
          safe: true,
          changes: [
            {
              path: ".gitignore",
              kind: "create",
              content: `${required.map((r) => r.entry).join("\n")}\n.env.*\n!.env.example\ndist/\ncoverage/\n*.log\n`,
            },
          ],
        },
      });
    } else {
      const missing = required.filter((r) => !r.test.test(gitignore));
      if (missing.length) {
        out.push({
          id: "PD-GIT-003",
          category: "git",
          severity: "warning",
          title: ".gitignore is missing common entries",
          message: `.gitignore does not exclude: ${missing.map((m) => m.entry).join(", ")}.`,
          file: ".gitignore",
          remediation: "Add the missing entries.",
          fix: {
            description: `Append ${missing.map((m) => m.entry).join(", ")} to .gitignore`,
            safe: true,
            changes: [
              {
                path: ".gitignore",
                kind: "append",
                content: `${gitignore.endsWith("\n") ? "" : "\n"}${missing.map((m) => m.entry).join("\n")}\n`,
              },
            ],
          },
        });
      }
    }
    if (tracked) {
      const sizes = new Map(ctx.files().map((f) => [f.path, f.size]));
      for (const path of tracked) {
        const size = sizes.get(path);
        if (size !== undefined && size > 5 * 1024 * 1024) {
          out.push({
            id: "PD-GIT-004",
            category: "git",
            severity: "warning",
            title: "Large file committed",
            message: `${path} is ${(size / 1024 / 1024).toFixed(1)} MB. Large blobs slow down every clone forever.`,
            file: path,
            remediation: "Remove it from history or track it with Git LFS.",
          });
        }
      }
      const buildDirs = ["node_modules/", "dist/", ".next/", "coverage/", "__pycache__/"];
      const committed = buildDirs.filter((d) => [...tracked].some((p) => p.startsWith(d)));
      if (committed.length) {
        out.push({
          id: "PD-GIT-005",
          category: "git",
          severity: "warning",
          title: "Generated files are committed",
          message: `Tracked files exist under ${committed.join(", ")}.`,
          remediation: `Run \`git rm -r --cached ${committed.join(" ")}\` and add them to .gitignore.`,
        });
      }
    }
    return out;
  },
};
