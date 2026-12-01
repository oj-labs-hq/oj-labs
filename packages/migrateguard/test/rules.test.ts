import { describe, expect, it } from "vitest";
import { analyzeMigrations, analyzeSql } from "../src/core/analyzer.js";
import { SchemaModel } from "../src/core/schema.js";
import type { Dialect, MigrationFile } from "../src/core/types.js";

const ids = async (sql: string, dialect: Dialect = "postgres") =>
  (await analyzeSql(sql, { dialect })).map((f) => f.ruleId);

const file = (path: string, content: string, version = path.split("_")[0]!): MigrationFile => ({
  path,
  absolutePath: path,
  name: path,
  version,
  content,
  isDown: false,
});

describe("destructive operations", () => {
  it("MG001 flags dropping a column on an existing table", async () => {
    const findings = await analyzeSql("ALTER TABLE users DROP COLUMN email;");
    expect(findings[0]).toMatchObject({
      ruleId: "MG001",
      severity: "critical",
      confidence: "confirmed",
      line: 1,
    });
    expect(findings[0]!.message).toContain("users.email");
  });

  it("does not flag destructive changes to tables created in the same migration", async () => {
    expect(
      await ids("CREATE TABLE tmp (id int, x int); ALTER TABLE tmp DROP COLUMN x; DROP TABLE tmp;"),
    ).toEqual([]);
  });

  it("MG002, MG003, MG015, MG016 flag table, truncate, schema and cascade drops", async () => {
    expect(await ids("DROP TABLE users;")).toContain("MG002");
    expect(await ids("TRUNCATE sessions;")).toContain("MG003");
    expect(await ids("DROP SCHEMA billing CASCADE;")).toEqual(
      expect.arrayContaining(["MG015", "MG016"]),
    );
    expect(await ids("DROP TABLE a CASCADE;")).toEqual(expect.arrayContaining(["MG002", "MG016"]));
  });

  it("MG004 flags unbounded UPDATE and DELETE", async () => {
    const f = await analyzeSql(
      "UPDATE users SET active = false; DELETE FROM sessions; DELETE FROM sessions WHERE expired;",
    );
    expect(f.filter((x) => x.ruleId === "MG004").map((x) => [x.severity, x.line])).toEqual([
      ["critical", 1],
      ["error", 1],
    ]);
  });
});

describe("backward compatibility", () => {
  it("MG005/MG006 flag renames", async () => {
    expect(await ids("ALTER TABLE users RENAME COLUMN name TO full_name;")).toContain("MG005");
    expect(await ids("ALTER TABLE users RENAME TO accounts;")).toContain("MG006");
    expect(await ids("RENAME TABLE users TO accounts;", "mysql")).toContain("MG006");
    expect(await ids("ALTER TABLE users CHANGE name full_name VARCHAR(10);", "mysql")).toContain(
      "MG005",
    );
  });

  it("MG008 flags NOT NULL columns without default", async () => {
    expect(await ids("ALTER TABLE users ADD COLUMN tenant_id bigint NOT NULL;")).toContain("MG008");
    expect(
      await ids("ALTER TABLE users ADD COLUMN tenant_id bigint NOT NULL DEFAULT 0;"),
    ).not.toContain("MG008");
    expect(await ids("ALTER TABLE users ADD COLUMN tenant_id bigint;")).not.toContain("MG008");
  });
});

describe("locking and rewrites", () => {
  it("MG007 flags type changes but allows safe widening in PostgreSQL", async () => {
    const before = file(
      "001_init.sql",
      "CREATE TABLE users (id int PRIMARY KEY, name varchar(50), age int);",
    );
    const narrowing = file("002_alter.sql", "ALTER TABLE users ALTER COLUMN age TYPE smallint;");
    const widening = file(
      "003_alter.sql",
      "ALTER TABLE users ALTER COLUMN name TYPE varchar(200);",
    );
    const { findings } = await analyzeMigrations({
      dialect: "postgres",
      migrations: [before, narrowing, widening],
      analyze: (f) => f.path !== "001_init.sql",
    });
    const mg007 = findings.filter((f) => f.ruleId === "MG007");
    expect(mg007).toHaveLength(1);
    expect(mg007[0]!.file).toBe("002_alter.sql");
    expect(mg007[0]!.message).toContain("from INT to SMALLINT");
  });

  it("MG010 requires CONCURRENTLY for indexes on existing tables", async () => {
    expect(await ids("CREATE INDEX idx_users_email ON users (email);")).toContain("MG010");
    expect(await ids("CREATE INDEX CONCURRENTLY idx_users_email ON users (email);")).not.toContain(
      "MG010",
    );
    expect(await ids("CREATE INDEX idx ON users (email);", "mysql")).not.toContain("MG010");
  });

  it("MG018 rejects CONCURRENTLY inside an explicit transaction", async () => {
    expect(await ids("BEGIN; CREATE INDEX CONCURRENTLY i ON users (a); COMMIT;")).toContain(
      "MG018",
    );
  });

  it("MG012 flags volatile defaults in PostgreSQL and ALTERs without ALGORITHM in MySQL", async () => {
    expect(
      await ids("ALTER TABLE users ADD COLUMN token uuid DEFAULT gen_random_uuid();"),
    ).toContain("MG012");
    expect(
      await ids("ALTER TABLE users ADD COLUMN created_at timestamptz DEFAULT now();"),
    ).not.toContain("MG012");
    expect(await ids("ALTER TABLE users ADD COLUMN bio TEXT;", "mysql")).toContain("MG012");
    expect(
      await ids("ALTER TABLE users ADD COLUMN bio TEXT, ALGORITHM=INSTANT;", "mysql"),
    ).not.toContain("MG012");
  });

  it("MG013/MG014 recommend NOT VALID and USING INDEX", async () => {
    expect(
      await ids(
        "ALTER TABLE orders ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users (id);",
      ),
    ).toContain("MG013");
    expect(
      await ids(
        "ALTER TABLE orders ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users (id) NOT VALID;",
      ),
    ).not.toContain("MG013");
    expect(await ids("ALTER TABLE users ADD CONSTRAINT u UNIQUE (email);")).toContain("MG014");
    expect(
      await ids("ALTER TABLE users ADD CONSTRAINT u UNIQUE USING INDEX users_email_idx;"),
    ).not.toContain("MG014");
  });

  it("MG009 flags SET NOT NULL unless the check-constraint pattern is used", async () => {
    expect(await ids("ALTER TABLE users ALTER COLUMN email SET NOT NULL;")).toContain("MG009");
    expect(
      await ids(`ALTER TABLE users VALIDATE CONSTRAINT email_not_null;
                 ALTER TABLE users ALTER COLUMN email SET NOT NULL;`),
    ).not.toContain("MG009");
  });

  it("MG025 suggests lock_timeout, and is satisfied when set", async () => {
    expect(await ids("ALTER TABLE users ADD COLUMN x int;")).toContain("MG025");
    expect(await ids("SET lock_timeout = '5s'; ALTER TABLE users ADD COLUMN x int;")).not.toContain(
      "MG025",
    );
  });

  it("skips lock warnings for tables known to be small", async () => {
    const db = new SchemaModel();
    db.source = "database";
    db.tables.set("settings", {
      name: "settings",
      columns: new Map(),
      indexes: [],
      foreignKeys: [],
      rowEstimate: 12,
    });
    const { findings } = await analyzeMigrations({
      dialect: "postgres",
      databaseSchema: db,
      migrations: [file("005_idx.sql", "CREATE INDEX idx ON settings (key);")],
    });
    expect(findings.map((f) => f.ruleId)).not.toContain("MG010");
  });
});

describe("integrity and ordering", () => {
  it("MG021 flags foreign keys without an index, unless indexed later in the file", async () => {
    const unindexed =
      "CREATE TABLE comments (id int PRIMARY KEY, post_id int REFERENCES posts(id));";
    expect(await ids(unindexed)).toContain("MG021");
    expect(
      await ids(`${unindexed} CREATE INDEX comments_post_id_idx ON comments (post_id);`),
    ).not.toContain("MG021");
    expect(await ids(unindexed, "mysql")).not.toContain("MG021");
  });

  it("MG019 detects references to tables created by a later migration", async () => {
    const { findings } = await analyzeMigrations({
      dialect: "postgres",
      migrations: [
        file(
          "001_comments.sql",
          "CREATE TABLE comments (id int PRIMARY KEY, post_id int REFERENCES posts(id));",
        ),
        file("002_posts.sql", "CREATE TABLE posts (id int PRIMARY KEY);"),
      ],
    });
    expect(findings.find((f) => f.ruleId === "MG019")).toMatchObject({ file: "001_comments.sql" });
  });

  it("MG019 respects assumeExistingTables", async () => {
    const { findings } = await analyzeMigrations({
      dialect: "postgres",
      assumeExistingTables: ["auth.users"],
      migrations: [
        file(
          "001_profiles.sql",
          "CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users(id));",
        ),
      ],
    });
    expect(findings.map((f) => f.ruleId)).not.toContain("MG019");
  });

  it("MG020 detects duplicate versions", async () => {
    const { findings } = await analyzeMigrations({
      dialect: "postgres",
      migrations: [file("001_a.sql", "SELECT 1;"), file("001_b.sql", "SELECT 2;")],
    });
    expect(findings.find((f) => f.ruleId === "MG020")?.message).toContain("Version 001");
  });

  it("MG020/MG026 use database history for out-of-order and missing files", async () => {
    const { findings } = await analyzeMigrations({
      dialect: "postgres",
      databaseSchema: Object.assign(new SchemaModel(), { source: "database" as const }),
      history: {
        table: "knex_migrations",
        tool: "Knex",
        applied: [{ id: "001_a.sql" }, { id: "003_c.sql" }, { id: "009_gone.sql" }],
      },
      migrations: [
        file("001_a.sql", "SELECT 1;"),
        file("002_b.sql", "SELECT 1;"),
        file("003_c.sql", "SELECT 1;"),
      ],
    });
    expect(findings.find((f) => f.ruleId === "MG020")?.file).toBe("002_b.sql");
    expect(findings.find((f) => f.ruleId === "MG026")?.message).toContain("009_gone.sql");
  });
});

describe("dialect compatibility (MG024)", () => {
  it("flags engine-specific syntax", async () => {
    expect(await ids("ALTER TABLE t MODIFY COLUMN a INT;")).toContain("MG024");
    expect(await ids("ALTER TABLE t ALTER COLUMN a SET NOT NULL;", "mysql")).toContain("MG024");
    expect(await ids("CREATE INDEX CONCURRENTLY i ON t (a);", "sqlite")).toContain("MG024");
    expect(await ids("ALTER TABLE t ALTER COLUMN a TYPE text;", "sqlite")).toContain("MG024");
    expect(await ids("ALTER TABLE t ADD COLUMN a int, ADD COLUMN b int;", "sqlite")).toContain(
      "MG024",
    );
  });
});

describe("suppressions and settings", () => {
  it("honours disable-next-line comments", async () => {
    const sql =
      "-- migrateguard-disable-next-line MG001 -- backed up in ticket OPS-12\nALTER TABLE users DROP COLUMN legacy;";
    expect(await ids(sql)).not.toContain("MG001");
  });

  it("honours file-level disables", async () => {
    expect(await ids("-- migrateguard-disable MG010, MG025\nCREATE INDEX i ON users (a);")).toEqual(
      [],
    );
  });

  it("only suppresses the named rule", async () => {
    const sql = "-- migrateguard-disable-next-line MG010\nALTER TABLE users DROP COLUMN legacy;";
    expect(await ids(sql)).toContain("MG001");
  });

  it("applies severity overrides and turns rules off by id or name", async () => {
    const f = await analyzeSql("ALTER TABLE users DROP COLUMN x; CREATE INDEX i ON users (a);", {
      ruleSettings: { MG001: "warning", "create-index-non-concurrently": "off", MG025: "off" },
    });
    expect(f.map((x) => [x.ruleId, x.severity])).toEqual([["MG001", "warning"]]);
  });
});

describe("invalid SQL", () => {
  it("MG023 reports tokenisation errors without crashing", async () => {
    const f = await analyzeSql("ALTER TABLE users ADD COLUMN note text DEFAULT 'unterminated;\n");
    expect(f.find((x) => x.ruleId === "MG023")).toMatchObject({ severity: "error", line: 1 });
  });

  it("MG022 surfaces statements it cannot analyse as info", async () => {
    const f = await analyzeSql("VACUUM FULL users;");
    expect(f).toEqual([expect.objectContaining({ ruleId: "MG022", severity: "info" })]);
  });

  it("every finding carries remediation and a documentation link", async () => {
    const f = await analyzeSql(
      "ALTER TABLE users DROP COLUMN a; DROP TABLE b; UPDATE c SET d = 1;",
    );
    for (const x of f) {
      expect(x.remediation.length).toBeGreaterThan(10);
      expect(x.docsUrl).toMatch(new RegExp(`#${x.ruleId.toLowerCase()}$`));
    }
  });
});
