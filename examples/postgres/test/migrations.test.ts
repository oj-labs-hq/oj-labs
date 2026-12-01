import { copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  PostgresAdapter,
  analyzeMigrations,
  discoverMigrations,
  runCheck,
  splitStatements,
} from "@oj-labs/migrateguard";

const root = resolve(__dirname, "..");

describe("PostgreSQL example", () => {
  it("the committed migrations pass", async () => {
    const { result } = await runCheck({ cwd: root, database: "never" });
    expect(result.status).not.toBe("fail");
    expect(result.migrationsAnalyzed).toHaveLength(2);
  });

  it("the risky pending migration is blocked with specific findings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mg-example-"));
    cpSync(root, dir, { recursive: true, filter: (src) => !src.includes("node_modules") });
    copyFileSync(
      join(root, "pending/20250301000000_risky_change.sql"),
      join(dir, "migrations/20250301000000_risky_change.sql"),
    );
    const { result } = await runCheck({
      cwd: dir,
      database: "never",
      files: ["migrations/20250301000000_risky_change.sql"],
    });
    expect(result.status).toBe("fail");
    expect(result.findings.map((f) => f.ruleId)).toEqual(
      expect.arrayContaining(["MG001", "MG007", "MG008", "MG013"]),
    );
  });

  it("migrations apply cleanly to a real PostgreSQL (PGlite) and match the replayed schema", async () => {
    const db = new PGlite();
    const files = await discoverMigrations({ cwd: root, patterns: ["migrations/*.sql"] });
    // One statement at a time: a multi-statement string runs as one implicit transaction,
    // which PostgreSQL rejects for CREATE INDEX CONCURRENTLY (exactly like a real migration runner).
    for (const f of files)
      for (const s of splitStatements(f.content, "postgres").statements) await db.exec(s.text);
    const live = await new PostgresAdapter(db).inspectSchema();
    const { finalSchema } = await analyzeMigrations({
      dialect: "postgres",
      migrations: files,
      rules: [],
    });
    expect([...live.tables.keys()].sort()).toEqual([...finalSchema.tables.keys()].sort());
    expect(live.hasCoveringIndex("orders", ["account_id"])).toBe(true);
  });
});
