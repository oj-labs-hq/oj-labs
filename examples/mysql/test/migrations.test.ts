import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeSql, connect, runCheck } from "@oj-labs/migrateguard";

describe("MySQL example", () => {
  it("passes for the committed migrations", async () => {
    const { result } = await runCheck({ cwd: resolve(__dirname, ".."), database: "never" });
    expect(result.findings.filter((f) => f.severity !== "info")).toEqual([]);
  });

  it("flags MySQL-specific risks", async () => {
    const ids = (
      await analyzeSql("ALTER TABLE products MODIFY COLUMN name VARCHAR(100) NOT NULL;", {
        dialect: "mysql",
      })
    ).map((f) => f.ruleId);
    expect(ids).toEqual(expect.arrayContaining(["MG007", "MG012"]));
  });

  // Runs only when a MySQL server is available, e.g. `docker compose up -d mysql` and
  // MYSQL_URL=mysql://oj:oj@localhost:3306/oj. Skipped (not faked) otherwise.
  it.skipIf(!process.env.MYSQL_URL)("inspects a live MySQL schema read-only", async () => {
    const adapter = await connect(process.env.MYSQL_URL!, "mysql");
    const schema = await adapter.inspectSchema();
    expect(schema.source).toBe("database");
    await adapter.close();
  });
});
