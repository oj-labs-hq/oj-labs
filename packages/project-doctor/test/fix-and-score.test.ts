import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diagnose } from "../src/core/diagnose.js";
import { applyFixes, lineDiff, planFixes } from "../src/core/fix.js";
import { computeScore, gradeFor } from "../src/core/score.js";
import type { Diagnostic } from "../src/core/types.js";
import { makeProject } from "./helpers.js";

const diag = (id: string, severity: Diagnostic["severity"]): Diagnostic => ({
  id,
  severity,
  category: "structure",
  title: "",
  message: "",
  remediation: "",
});

describe("score", () => {
  it("follows the documented formula", () => {
    expect(computeScore([])).toBe(100);
    expect(computeScore([diag("A", "error"), diag("B", "warning"), diag("C", "info")])).toBe(87);
  });

  it("caps each rule at three occurrences", () => {
    expect(computeScore(Array.from({ length: 10 }, () => diag("A", "error")))).toBe(70);
  });

  it("never drops below zero and maps to grades", () => {
    expect(computeScore(Array.from({ length: 20 }, (_, i) => diag(`R${i}`, "error")))).toBe(0);
    expect([gradeFor(95), gradeFor(85), gradeFor(75), gradeFor(65), gradeFor(10)]).toEqual([
      "A",
      "B",
      "C",
      "D",
      "F",
    ]);
  });
});

describe("safe automatic fixes", () => {
  it("merges appends to the same file and deduplicates lines", async () => {
    const root = makeProject({
      "package.json": { name: "x" },
      ".gitignore": "node_modules/\n.env\n",
      ".env.example": "A=\n",
      ".env": "A=1\nB=2\n",
      "index.js": "process.env.C; process.env.D; process.env.B;\n",
    });
    const report = await diagnose({ root });
    const plans = planFixes(report.diagnostics);
    const envPlan = plans.find((p) => p.changes[0]?.path === ".env.example")!;
    expect(envPlan.changes[0]!.content.split("\n").filter(Boolean).sort()).toEqual([
      "B=",
      "C=",
      "D=",
    ]);
  });

  it("backs up modified files, never overwrites on create, and improves the score", async () => {
    const root = makeProject({
      "package.json": { name: "x" },
      ".gitignore": "dist/\n",
      Dockerfile: "FROM node:22\nUSER node\n",
    });
    const before = await diagnose({ root });
    const plans = planFixes(before.diagnostics);
    expect(plans.every((p) => p.safe)).toBe(true);
    const result = applyFixes(root, plans, new Date("2026-01-01T00:00:00Z"));
    expect(result.applied).toEqual(
      expect.arrayContaining([".gitignore", ".dockerignore", ".editorconfig"]),
    );
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe("dist/\n.env\nnode_modules/\n");
    expect(readFileSync(join(root, result.backups[0]!), "utf8")).toBe("dist/\n");
    const after = await diagnose({ root });
    expect(after.score).toBeGreaterThan(before.score);
    expect(() =>
      applyFixes(root, [
        {
          description: "x",
          safe: true,
          ruleIds: [],
          changes: [{ path: ".dockerignore", kind: "create", content: "x" }],
        },
      ]),
    ).toThrow(/refusing to overwrite/);
  });

  it("excludes behaviour-changing fixes unless requested", async () => {
    const root = makeProject({
      "package.json": { name: "x", devDependencies: { typescript: "5" } },
      "tsconfig.json": '{ "compilerOptions": {} }',
      "a.ts": "",
    });
    const report = await diagnose({ root });
    expect(planFixes(report.diagnostics).some((p) => p.ruleIds.includes("PD-TS-002"))).toBe(false);
    expect(
      planFixes(report.diagnostics, { includeUnsafe: true }).some((p) =>
        p.ruleIds.includes("PD-TS-002"),
      ),
    ).toBe(true);
  });

  it("refuses to write outside the project", () => {
    const root = makeProject({ "package.json": {} });
    expect(() =>
      applyFixes(root, [
        {
          description: "evil",
          safe: true,
          ruleIds: [],
          changes: [{ path: "../escape.txt", kind: "create", content: "x" }],
        },
      ]),
    ).toThrow(/outside the project/);
    expect(existsSync(join(root, "..", "escape.txt"))).toBe(false);
  });

  it("produces readable line diffs", () => {
    expect(lineDiff("a\nb\nc", "a\nc\nd")).toEqual([
      { op: " ", line: "a" },
      { op: "-", line: "b" },
      { op: " ", line: "c" },
      { op: "+", line: "d" },
    ]);
  });

  it("is idempotent: a second run proposes nothing new for applied fixes", async () => {
    const root = makeProject({ "package.json": { name: "x" } });
    applyFixes(root, planFixes((await diagnose({ root })).diagnostics));
    const second = planFixes((await diagnose({ root })).diagnostics);
    expect(second).toEqual([]);
    writeFileSync(join(root, "touch"), "");
  });
});
