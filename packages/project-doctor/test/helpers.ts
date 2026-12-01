import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Creates a throwaway project from a map of relative path → contents. */
export function makeProject(
  files: Record<string, string | object>,
  options: { git?: boolean } = {},
): string {
  const root = mkdtempSync(join(tmpdir(), "pd-"));
  for (const [path, content] of Object.entries(files)) {
    const abs = join(root, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  if (options.git) {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    git("add", "-A");
    git("commit", "-qm", "init", "--no-verify");
  }
  return root;
}

/**
 * Builds secret-shaped strings at runtime so this repository never contains literal tokens
 * that secret scanners (including GitHub push protection) would flag.
 */
export const fakeSecrets = {
  aws: ["AK", "IA", "Q3EGRIUBHM", "6XKZ7P"].join(""),
  github: ["gh", "p_", "a".repeat(18), "B".repeat(18)].join(""),
  stripe: ["sk", "_live_", "4eC39HqLyjWDarjtT1zdp7dc"].join(""),
  privateKey: ["-----BEGIN ", "RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----"].join(
    "",
  ),
};
