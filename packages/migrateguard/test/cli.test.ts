import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const cli = resolve(__dirname, "../dist/cli.js");
const fixtures = resolve(__dirname, "fixtures");
const tmp = mkdtempSync(join(tmpdir(), "mg-cli-"));

function run(args: string[], cwd: string, env: Record<string, string> = {}) {
  const res = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      GITHUB_ACTIONS: "",
      DATABASE_URL: "",
      ...env,
    },
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

beforeAll(() => {
  if (!existsSync(cli))
    throw new Error("Build the package first: pnpm --filter @oj-labs/migrateguard build");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("migrateguard check", () => {
  it("exits 1 and prints findings for risky migrations", () => {
    const r = run(["check"], join(fixtures, "risky"));
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("CRITICAL  MG001");
    expect(r.stdout).toContain("WARNING   MG010");
    expect(r.stdout).toContain("migrations/20240301000000_cleanup.sql");
    expect(r.stdout).toContain("Result: FAILED");
  });

  it("exits 0 for safe migrations", () => {
    const r = run(["check"], join(fixtures, "safe"));
    expect(r.stdout).toContain("No issues found.");
    expect(r.stdout).toContain("Result: PASS");
    expect(r.code).toBe(0);
  });

  it("applies environment thresholds and rule overrides", () => {
    const lenient = run(["check", "--environment", "lenient"], join(fixtures, "risky"));
    expect(lenient.code).toBe(0);
    expect(lenient.stdout).toContain("REVIEW REQUIRED");
    const unknown = run(["check", "--environment", "staging"], join(fixtures, "risky"));
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("MG_UNKNOWN_ENVIRONMENT");
  });

  it("supports --fail-on to tighten the threshold", () => {
    expect(
      run(
        ["check", "--fail-on", "warning", "migrations/20240201000000_add_published.sql"],
        join(fixtures, "risky"),
      ).code,
    ).toBe(1);
    expect(
      run(
        ["check", "--fail-on", "critical", "migrations/20240201000000_add_published.sql"],
        join(fixtures, "risky"),
      ).code,
    ).toBe(0);
  });

  it("only analyses the given files but replays the rest for context", () => {
    const r = run(
      ["check", "--format", "json", "migrations/20240201000000_add_published.sql"],
      join(fixtures, "risky"),
    );
    const json = JSON.parse(r.stdout);
    expect(json.migrationsAnalyzed).toEqual(["migrations/20240201000000_add_published.sql"]);
    expect(json.findings.map((f: { ruleId: string }) => f.ruleId)).toEqual(["MG010"]);
  });

  it("emits valid machine-readable JSON and SARIF", () => {
    const json = JSON.parse(run(["check", "-f", "json"], join(fixtures, "risky")).stdout);
    expect(json).toMatchObject({
      tool: "migrateguard",
      schemaVersion: 1,
      status: "fail",
      summary: { critical: 1 },
    });
    const sarif = JSON.parse(run(["check", "-f", "sarif"], join(fixtures, "risky")).stdout);
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].results[0].locations[0].physicalLocation.region.startLine).toBeGreaterThan(
      0,
    );
  });

  it("writes GitHub annotations in --ci mode on GitHub Actions", () => {
    const r = run(["check", "--ci"], join(fixtures, "risky"), { GITHUB_ACTIONS: "true" });
    expect(r.stdout).toMatch(/^::error file=migrations\/20240301000000_cleanup.sql,line=2/m);
    expect(r.stdout).not.toMatch(/\u001b\[/);
  });

  it("loads custom rules", () => {
    const r = run(["check", "-f", "json"], join(fixtures, "custom-rule"));
    const findings = JSON.parse(r.stdout).findings as Array<{ ruleId: string; message: string }>;
    expect(findings.filter((f) => f.ruleId === "ACME001").map((f) => f.message)).toEqual([
      'Table "widgets" has no COMMENT ON TABLE.',
    ]);
  });

  it("fails clearly on invalid configuration", () => {
    const dir = join(tmp, "bad-config");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "migrateguard.config.json"),
      JSON.stringify({ dialect: "oracle", failOn: "loud" }),
    );
    const r = run(["check"], dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("MG_CONFIG_INVALID");
    expect(r.stderr).toContain("dialect");
  });

  it("requires a database when --database is passed and none is configured", () => {
    const r = run(["check", "--database"], join(fixtures, "safe"));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("DATABASE_URL");
  });

  it("exits 3 and redacts credentials when the database is unreachable", () => {
    const r = run(["check"], join(fixtures, "safe"), {
      DATABASE_URL: "postgres://app:s3cret@127.0.0.1:1/db",
    });
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("MG_DB_CONNECTION_FAILED");
    expect(r.stderr).not.toContain("s3cret");
  });
});

describe("migrateguard inspect / init / config / rules", () => {
  it("inspects a single file", () => {
    const r = run(["inspect", "migrations/20240301000000_cleanup.sql"], join(fixtures, "risky"));
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("MG001");
  });

  it("prints the parsed AST", () => {
    const r = run(
      ["inspect", "--ast", "migrations/20240301000000_cleanup.sql"],
      join(fixtures, "risky"),
    );
    expect(JSON.parse(r.stdout).statements[0]).toMatchObject({
      kind: "alter_table",
      table: "users",
      line: 2,
    });
  });

  it("init detects Prisma projects and refuses to overwrite", () => {
    const dir = join(tmp, "prisma-app");
    mkdirSync(join(dir, "prisma", "migrations"), { recursive: true });
    writeFileSync(
      join(dir, "prisma", "schema.prisma"),
      'datasource db {\n  provider = "mysql"\n  url = env("DATABASE_URL")\n}\n',
    );
    const first = run(["init", "--github-action"], dir);
    expect(first.code).toBe(0);
    const config = JSON.parse(readFileSync(join(dir, "migrateguard.config.json"), "utf8"));
    expect(config).toMatchObject({
      dialect: "mysql",
      migrations: ["prisma/migrations/**/migration.sql"],
    });
    expect(readFileSync(join(dir, ".github/workflows/migrateguard.yml"), "utf8")).toContain(
      "migrateguard check --ci",
    );
    const second = run(["init"], dir);
    expect(second.code).toBe(2);
    expect(second.stderr).toContain("--force");
  });

  it("config prints the effective configuration for an environment", () => {
    const r = run(["config", "--environment", "production"], join(fixtures, "risky"));
    expect(JSON.parse(r.stdout)).toMatchObject({ failOn: "warning", dialect: "postgres" });
  });

  it("rules lists and explains rules", () => {
    expect(run(["rules"], tmp).stdout).toMatch(/MG001\s+critical/);
    const detail = run(["rules", "drop-column"], tmp);
    expect(detail.stdout).toContain("expand/contract");
    expect(run(["rules", "MG999"], tmp).code).toBe(2);
  });

  it("prints help and version", () => {
    expect(run(["--help"], tmp).stdout).toContain("Exit codes:");
    expect(run(["--version"], tmp).stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("works when the project path contains spaces", () => {
    const dir = join(tmp, "my project");
    cpSync(join(fixtures, "risky"), dir, { recursive: true });
    const r = run(["check", "--cwd", dir], tmp);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("migrations/20240301000000_cleanup.sql");
  });
});
