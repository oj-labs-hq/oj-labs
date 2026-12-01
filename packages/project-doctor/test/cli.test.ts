import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { makeProject } from "./helpers.js";

const cli = resolve(__dirname, "../dist/cli.js");

function run(args: string[], cwd: string) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", CI: "1" },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("project-doctor CLI", () => {
  it("prints the health summary and exits 1 on errors", () => {
    const root = makeProject({
      "package.json": { name: "demo-app", dependencies: { express: "4.0.0" } },
      "src/a.js": 'require("axios")',
    });
    const r = run(["check"], root);
    expect(r.stdout).toContain("Project Doctor");
    expect(r.stdout).toContain("Project:         demo-app");
    expect(r.stdout).toMatch(/Overall Health: \d+\/100/);
    expect(r.stdout).toContain("PD-DEP-006");
    expect(r.code).toBe(1);
  });

  it("supports --min-score and --fail-on", () => {
    const root = makeProject({
      "package.json": { name: "x", private: true, scripts: { test: "vitest" } },
      "README.md": "#",
      ".gitignore": "node_modules/\n.env\n",
    });
    expect(run(["check", "--fail-on", "error"], root).code).toBe(0);
    expect(run(["check", "--min-score", "100"], root).code).toBe(1);
  });

  it("analyze accepts a path and writes JSON, Markdown and HTML", () => {
    const root = makeProject({ "package.json": { name: "x" } });
    const json = JSON.parse(run(["analyze", root, "-f", "json"], process.cwd()).stdout);
    expect(json).toMatchObject({ tool: "project-doctor", schemaVersion: 1 });
    expect(run(["analyze", root, "-f", "markdown"], process.cwd()).stdout).toContain(
      "# Project Doctor report",
    );
    run(["report"], root);
    expect(readFileSync(join(root, "project-doctor-report.html"), "utf8")).toContain(
      "<!doctype html>",
    );
  });

  it("--fix without --yes in a non-interactive shell previews but does not modify files", () => {
    const root = makeProject({ "package.json": { name: "x" } });
    const r = run(["check", "--fix"], root);
    expect(r.stderr).toContain("Proposed changes");
    expect(r.stderr).toContain("Not applied");
    expect(existsSync(join(root, ".gitignore"))).toBe(false);
  });

  it("--fix --yes applies safe fixes and reports the new score", () => {
    const root = makeProject({ "package.json": { name: "x" } });
    const r = run(["check", "--fix", "--yes"], root);
    expect(existsSync(join(root, ".gitignore"))).toBe(true);
    expect(r.stderr).toContain("Health score is now");
  });

  it("init creates a config once", () => {
    const root = makeProject({});
    expect(run(["init"], root).code).toBe(0);
    expect(run(["init"], root).code).toBe(2);
  });

  it("doctor checks the local toolchain", () => {
    const root = makeProject({ "package.json": { name: "x", engines: { node: ">=1" } } });
    const r = run(["doctor"], root);
    expect(r.stdout).toContain("node");
    expect(r.stdout).toContain("git");
  });

  it("exits 2 for invalid configuration and missing paths", () => {
    const root = makeProject({ ".project-doctor.json": { failOn: "panic" } });
    expect(run(["check"], root).code).toBe(2);
    expect(run(["check", join(root, "nope")], root).code).toBe(2);
  });
});
