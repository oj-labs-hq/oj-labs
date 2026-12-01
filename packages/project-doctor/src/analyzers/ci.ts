import semver from "semver";
import { parse as parseYaml } from "yaml";
import type { Analyzer, Diagnostic } from "../core/types.js";

interface Workflow {
  permissions?: unknown;
  jobs?: Record<
    string,
    {
      permissions?: unknown;
      steps?: Array<{ uses?: string; run?: string; with?: Record<string, unknown> }>;
    }
  >;
}

const OTHER_CI = [
  ".gitlab-ci.yml",
  ".circleci/config.yml",
  "azure-pipelines.yml",
  "bitbucket-pipelines.yml",
  ".travis.yml",
  "Jenkinsfile",
  ".buildkite/pipeline.yml",
];

export const ciAnalyzer: Analyzer = {
  id: "ci",
  name: "CI/CD",
  categories: ["ci"],
  appliesTo: () => true,
  run(ctx) {
    const out: Diagnostic[] = [];
    const workflows = ctx
      .files()
      .filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f.path))
      .map((f) => f.path);
    const other = OTHER_CI.filter((f) => ctx.exists(f));
    if (workflows.length === 0 && other.length === 0) {
      out.push({
        id: "PD-CI-001",
        category: "ci",
        severity: "warning",
        title: "No CI configuration",
        message: "No continuous integration configuration was found.",
        remediation:
          "Add a workflow that installs, lints, type-checks and tests every pull request.",
      });
      return out;
    }

    let runsTests = other.length > 0; // other CI systems are not parsed; assume they test
    const ciNodeVersions: Array<{ version: string; file: string }> = [];
    for (const file of workflows) {
      const text = ctx.readText(file) ?? "";
      let wf: Workflow;
      try {
        wf = (parseYaml(text) ?? {}) as Workflow;
      } catch (err) {
        out.push({
          id: "PD-CI-005",
          category: "ci",
          severity: "error",
          title: "Invalid workflow YAML",
          message: `${file}: ${(err as Error).message.split("\n")[0]}`,
          file,
          remediation: "Fix the YAML syntax; GitHub will not run this workflow.",
        });
        continue;
      }
      const jobs = Object.values(wf.jobs ?? {});
      if (wf.permissions === undefined && jobs.some((j) => j.permissions === undefined)) {
        out.push({
          id: "PD-CI-003",
          category: "ci",
          severity: "info",
          title: "Workflow token permissions not restricted",
          message: `${file} does not declare \`permissions\`, so GITHUB_TOKEN gets the repository default (often write).`,
          file,
          remediation:
            "Add `permissions: { contents: read }` at the top level and grant more per job only when needed.",
        });
      }
      for (const job of jobs) {
        for (const step of job.steps ?? []) {
          if (
            step.run &&
            /\b(test|vitest|jest|pytest|go test|phpunit|mocha|turbo run test)\b/.test(step.run)
          )
            runsTests = true;
          if (step.uses && !step.uses.startsWith("./") && !step.uses.startsWith("docker://")) {
            const ref = step.uses.split("@")[1];
            if (!ref || ["master", "main", "latest", "HEAD"].includes(ref)) {
              const line = text.split(/\r?\n/).findIndex((l) => l.includes(step.uses!)) + 1;
              out.push({
                id: "PD-CI-002",
                category: "ci",
                severity: "warning",
                title: "Action not pinned",
                message: `${step.uses} ${ref ? `tracks the moving ref "${ref}"` : "has no version"}.`,
                file,
                line: line || undefined,
                remediation:
                  "Pin actions to a release tag (e.g. @v4) or, for third-party actions, a full commit SHA.",
              });
            }
          }
          const nodeVersion = step.uses?.startsWith("actions/setup-node")
            ? step.with?.["node-version"]
            : undefined;
          if (typeof nodeVersion === "string" || typeof nodeVersion === "number")
            ciNodeVersions.push({ version: String(nodeVersion), file });
        }
      }
    }
    if (!runsTests) {
      out.push({
        id: "PD-CI-004",
        category: "ci",
        severity: "warning",
        title: "CI does not run tests",
        message: "No workflow step appears to run a test command.",
        remediation: "Add a step that runs your test suite on every pull request.",
      });
    }

    const engines = ctx.packageJson?.engines?.node;
    if (engines && semver.validRange(engines)) {
      for (const { version, file } of ciNodeVersions) {
        const coerced = semver.coerce(version);
        if (coerced && !semver.satisfies(coerced, engines)) {
          out.push({
            id: "PD-CI-006",
            category: "ci",
            severity: "warning",
            title: "CI Node.js version outside engines range",
            message: `CI uses Node ${version}, but package.json requires ${engines}.`,
            file,
            remediation:
              "Align setup-node's node-version with engines.node (or use node-version-file: .nvmrc).",
          });
        }
      }
    }
    return out;
  },
};
