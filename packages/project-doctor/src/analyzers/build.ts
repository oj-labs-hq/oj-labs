import semver from "semver";
import type { Analyzer, Diagnostic } from "../core/types.js";

export const buildAnalyzer: Analyzer = {
  id: "build",
  name: "Build and runtime configuration",
  categories: ["build"],
  appliesTo: () => true,
  run(ctx) {
    const out: Diagnostic[] = [];
    const pkg = ctx.packageJson;
    if (pkg && !pkg.private && !pkg.engines?.node) {
      out.push({
        id: "PD-BUILD-001",
        category: "build",
        severity: "info",
        title: "No engines.node",
        message: "package.json does not declare which Node.js versions are supported.",
        file: "package.json",
        remediation: 'Add "engines": { "node": ">=22" } (matching what you test in CI).',
      });
    }
    const nvmrc = (ctx.readText(".nvmrc") ?? ctx.readText(".node-version"))?.trim();
    const engines = pkg?.engines?.node;
    if (nvmrc && engines && semver.validRange(engines)) {
      const v = semver.coerce(nvmrc.replace(/^v/, ""));
      if (v && !semver.satisfies(v, engines)) {
        out.push({
          id: "PD-BUILD-002",
          category: "build",
          severity: "warning",
          title: ".nvmrc conflicts with engines",
          message: `.nvmrc pins ${nvmrc} but engines.node is ${engines}.`,
          file: ctx.exists(".nvmrc") ? ".nvmrc" : ".node-version",
          remediation: "Make the local Node version satisfy engines.node.",
        });
      }
    }

    // Python
    const req = ctx.readText("requirements.txt");
    if (
      req !== undefined &&
      !ctx.exists("poetry.lock") &&
      !ctx.exists("uv.lock") &&
      !ctx.exists("Pipfile.lock")
    ) {
      const unpinned = req
        .split(/\r?\n/)
        .map((l) => l.replace(/#.*/, "").trim())
        .filter((l) => l && !l.startsWith("-") && !/==|===|@/.test(l));
      if (unpinned.length) {
        out.push({
          id: "PD-BUILD-003",
          category: "build",
          severity: "warning",
          title: "Unpinned Python requirements",
          message: `${unpinned.length} requirement(s) are not pinned with ==: ${unpinned.slice(0, 8).join(", ")}${unpinned.length > 8 ? ", …" : ""}.`,
          file: "requirements.txt",
          remediation:
            "Pin exact versions (pip-compile / uv pip compile) for reproducible deployments.",
        });
      }
    }
    // Go
    if (
      ctx.exists("go.mod") &&
      !ctx.exists("go.sum") &&
      /^require\b/m.test(ctx.readText("go.mod") ?? "")
    ) {
      out.push({
        id: "PD-BUILD-004",
        category: "build",
        severity: "warning",
        title: "go.sum missing",
        message:
          "go.mod has requirements but go.sum is not present, so module checksums are not verified.",
        file: "go.mod",
        remediation: "Run `go mod tidy` and commit go.sum.",
      });
    }
    // PHP
    if (ctx.exists("composer.json") && !ctx.exists("composer.lock")) {
      out.push({
        id: "PD-BUILD-005",
        category: "build",
        severity: "warning",
        title: "composer.lock missing",
        message: "Without composer.lock, every install may resolve different versions.",
        file: "composer.json",
        remediation: "Run `composer install` and commit composer.lock.",
      });
    }
    return out;
  },
};

export const deploymentAnalyzer: Analyzer = {
  id: "deployment",
  name: "Deployment readiness",
  categories: ["deployment"],
  appliesTo: (ctx) => ctx.detection.frameworks.length > 0,
  run(ctx) {
    const out: Diagnostic[] = [];
    const targets = [
      "Dockerfile",
      "vercel.json",
      "netlify.toml",
      "fly.toml",
      "render.yaml",
      "Procfile",
      "app.yaml",
      "railway.json",
      "railway.toml",
      "serverless.yml",
      "wrangler.toml",
      "amplify.yml",
      "nixpacks.toml",
      "k8s",
      "helm",
      "Chart.yaml",
    ];
    const isFrontendHost = ctx.detection.frameworks.some((f) =>
      ["Next.js", "Nuxt", "Astro", "SvelteKit", "Remix"].includes(f),
    );
    if (!targets.some((t) => ctx.exists(t)) && !isFrontendHost) {
      out.push({
        id: "PD-DEPLOY-001",
        category: "deployment",
        severity: "info",
        title: "No deployment configuration",
        message: "No Dockerfile or platform configuration was found.",
        remediation:
          "Add a Dockerfile or your platform's config so deployments are reproducible and reviewable.",
      });
    }
    if (ctx.detection.frameworks.includes("Next.js") && ctx.exists("Dockerfile")) {
      const config =
        ["next.config.js", "next.config.mjs", "next.config.ts"]
          .map((f) => ctx.readText(f))
          .find(Boolean) ?? "";
      if (!/output\s*:\s*["']standalone["']/.test(config)) {
        out.push({
          id: "PD-DEPLOY-003",
          category: "deployment",
          severity: "info",
          title: "Next.js standalone output not enabled",
          message: "Containerised Next.js apps are much smaller with output: 'standalone'.",
          remediation:
            "Set `output: 'standalone'` in next.config and copy .next/standalone in the Dockerfile.",
        });
      }
    }
    return out;
  },
};
