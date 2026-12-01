import { execFileSync } from "node:child_process";
import semver from "semver";
import type { PackageJson } from "./context.js";

export interface ToolCheck {
  tool: string;
  status: "ok" | "warning" | "missing";
  version?: string;
  message: string;
}

function versionOf(cmd: string, args: string[] = ["--version"]): string | undefined {
  try {
    // shell: true is needed on Windows for .cmd shims (npm, pnpm, yarn); arguments are constants.
    const out = execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15_000,
      shell: process.platform === "win32",
    });
    return /\d+\.\d+(\.\d+)?/.exec(out)?.[0];
  } catch {
    return undefined;
  }
}

/**
 * Checks the developer's machine against what the project expects: Node version vs engines,
 * the declared package manager and its version, and supporting tools the project uses.
 */
export function checkToolchain(
  pkg: PackageJson | undefined,
  needs: { docker: boolean; python: boolean; go: boolean },
  probe = versionOf,
): ToolCheck[] {
  const checks: ToolCheck[] = [];
  const node = process.versions.node;
  const engines = pkg?.engines?.node;
  if (engines && semver.validRange(engines) && !semver.satisfies(node, engines)) {
    checks.push({
      tool: "node",
      status: "warning",
      version: node,
      message: `Node ${node} does not satisfy engines.node ${engines}.`,
    });
  } else {
    checks.push({
      tool: "node",
      status: "ok",
      version: node,
      message: engines ? `satisfies ${engines}` : "no engines constraint",
    });
  }

  const declared = pkg?.packageManager;
  if (declared) {
    const [name, wanted] = declared.split("@") as [string, string | undefined];
    const have = probe(name);
    if (!have)
      checks.push({
        tool: name,
        status: "missing",
        message: `${declared} is declared but ${name} is not installed. Run \`corepack enable\`.`,
      });
    else if (
      wanted &&
      semver.valid(semver.coerce(wanted)) &&
      semver.major(semver.coerce(wanted)!) !== semver.major(semver.coerce(have)!)
    ) {
      checks.push({
        tool: name,
        status: "warning",
        version: have,
        message: `project expects ${name}@${wanted}; installed ${have}. Run \`corepack enable\`.`,
      });
    } else
      checks.push({
        tool: name,
        status: "ok",
        version: have,
        message: wanted ? `matches ${declared}` : "installed",
      });
  }

  const git = probe("git");
  checks.push(
    git
      ? { tool: "git", status: "ok", version: git, message: "installed" }
      : { tool: "git", status: "missing", message: "git is not installed or not on PATH." },
  );
  if (needs.docker) {
    const docker = probe("docker");
    checks.push(
      docker
        ? { tool: "docker", status: "ok", version: docker, message: "installed" }
        : {
            tool: "docker",
            status: "missing",
            message: "The project uses Docker but docker is not on PATH.",
          },
    );
  }
  if (needs.python) {
    const py = probe("python3") ?? probe("python");
    checks.push(
      py
        ? { tool: "python", status: "ok", version: py, message: "installed" }
        : {
            tool: "python",
            status: "missing",
            message: "The project uses Python but no interpreter was found.",
          },
    );
  }
  if (needs.go) {
    const go = probe("go", ["version"]);
    checks.push(
      go
        ? { tool: "go", status: "ok", version: go, message: "installed" }
        : { tool: "go", status: "missing", message: "The project uses Go but go is not on PATH." },
    );
  }
  return checks;
}
