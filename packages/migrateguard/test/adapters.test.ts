import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresAdapter, SqliteAdapter, connect, connectSqlite } from "../src/adapters/index.js";
import { analyzeMigrations } from "../src/core/analyzer.js";
import type { MigrationFile } from "../src/core/types.js";

const require = createRequire(import.meta.url);
// node:sqlite ships with Node 22.5+. On older Node the SQLite suite is skipped, matching the
// adapter's documented requirement (connectSqlite reports MG_DRIVER_MISSING there).
const sqlite = (() => {
  try {
    return require("node:sqlite") as typeof import("node:sqlite");
  } catch {
    return undefined;
  }
})();

const dir = mkdtempSync(join(tmpdir(), "mg-adapter-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const file = (path: string, content: string): MigrationFile => ({
  path,
  absolutePath: path,
  name: path,
  version: path.split("_")[0]!,
  content,
  isDown: false,
});

describe.skipIf(!sqlite)("SQLite adapter (node:sqlite, real database)", () => {
  const dbPath = join(dir, "app.db");
  const DatabaseSync = sqlite?.DatabaseSync as NonNullable<typeof sqlite>["DatabaseSync"];
  beforeAll(() => {
    const setup = new DatabaseSync(dbPath);
    setup.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, name TEXT);
      CREATE UNIQUE INDEX users_email ON users (email);
      CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT);
      CREATE TABLE knex_migrations (id INTEGER PRIMARY KEY, name TEXT);
      INSERT INTO knex_migrations (name) VALUES ('001_init.sql');
    `);
    setup.close();
  });

  it("inspects tables, columns, indexes and foreign keys", async () => {
    const adapter = await connectSqlite(dbPath);
    const schema = await adapter.inspectSchema();
    expect([...schema.tables.keys()].sort()).toEqual(["knex_migrations", "posts", "users"]);
    expect(schema.table("users")!.columns.get("email")).toMatchObject({
      notNull: true,
      dataType: "TEXT",
    });
    expect(schema.hasCoveringIndex("users", ["email"])).toBe(true);
    expect(schema.table("posts")!.foreignKeys).toEqual([
      { columns: ["user_id"], referencesTable: "users", referencesColumns: ["id"] },
    ]);
    expect((await adapter.serverVersion()).major).toBeGreaterThan(3000);
    await adapter.close();
  });

  it("reads migration history", async () => {
    const adapter = await connectSqlite(dbPath);
    expect(await adapter.migrationHistory()).toEqual({
      table: "knex_migrations",
      tool: "Knex",
      applied: [{ id: "001_init.sql" }],
    });
    await adapter.close();
  });

  it("opens the database read-only", async () => {
    const adapter = await connectSqlite(dbPath);
    const db = (adapter as unknown as { db: InstanceType<typeof DatabaseSync> }).db;
    expect(() => db.exec("DROP TABLE users")).toThrow(/readonly/i);
    await adapter.close();
  });

  it("uses the live schema: pending migrations only, real table knowledge", async () => {
    const adapter = new SqliteAdapter(new DatabaseSync(dbPath, { readOnly: true }));
    const { findings, analyzed, skipped } = await analyzeMigrations({
      dialect: "sqlite",
      databaseSchema: await adapter.inspectSchema(),
      history: await adapter.migrationHistory(),
      migrations: [
        file("001_init.sql", "CREATE TABLE users (id INTEGER PRIMARY KEY);"),
        file("002_drop.sql", "ALTER TABLE posts DROP COLUMN title;"),
        file("003_bad.sql", "ALTER TABLE comments ADD COLUMN x int;"),
      ],
    });
    expect(skipped).toEqual(["001_init.sql"]);
    expect(analyzed).toEqual(["002_drop.sql", "003_bad.sql"]);
    expect(findings.map((f) => `${f.file}:${f.ruleId}`)).toEqual(
      expect.arrayContaining(["002_drop.sql:MG001", "003_bad.sql:MG019"]),
    );
    await adapter.close();
  });

  it("fails with a clear error when the file cannot be opened", async () => {
    await expect(connectSqlite(join(dir, "missing", "nope.db"))).rejects.toMatchObject({
      code: "MG_DB_CONNECTION_FAILED",
    });
  });
});

describe("PostgreSQL adapter (PGlite — real PostgreSQL compiled to WASM)", async () => {
  const { PGlite } = await import("@electric-sql/pglite");

  const makeDb = async () => {
    const db = new PGlite();
    await db.exec(`
      CREATE TABLE users (id bigserial PRIMARY KEY, email text NOT NULL, org_id bigint);
      CREATE TABLE orgs (id bigserial PRIMARY KEY, name text);
      ALTER TABLE users ADD CONSTRAINT users_org_fk FOREIGN KEY (org_id) REFERENCES orgs (id);
      CREATE INDEX users_email_idx ON users (email);
      CREATE SCHEMA billing;
      CREATE TABLE billing.invoices (id int PRIMARY KEY, user_id bigint REFERENCES users(id));
      CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz, rolled_back_at timestamptz);
      INSERT INTO _prisma_migrations VALUES ('20240101000000_init', now(), NULL), ('20240102000000_failed', NULL, NULL);
    `);
    return db;
  };

  it("inspects schema across schemas with foreign keys and indexes", async () => {
    const adapter = new PostgresAdapter(await makeDb());
    const schema = await adapter.inspectSchema();
    expect(schema.hasTable("users")).toBe(true);
    expect(schema.hasTable("billing.invoices")).toBe(true);
    expect(schema.table("users")!.columns.get("email")).toMatchObject({
      notNull: true,
      dataType: "TEXT",
    });
    expect(schema.hasCoveringIndex("users", ["email"])).toBe(true);
    expect(schema.table("users")!.foreignKeys[0]).toMatchObject({
      name: "users_org_fk",
      columns: ["org_id"],
      referencesTable: "orgs",
    });
    expect(schema.table("billing.invoices")!.foreignKeys[0]).toMatchObject({
      referencesTable: "users",
    });
    expect((await adapter.serverVersion()).major).toBeGreaterThanOrEqual(15);
  });

  it("only counts finished, non-rolled-back Prisma migrations", async () => {
    const adapter = new PostgresAdapter(await makeDb());
    const history = await adapter.migrationHistory();
    expect(history).toEqual({
      table: "_prisma_migrations",
      tool: "Prisma",
      applied: [{ id: "20240101000000_init" }],
    });
  });

  it("runs every query in a read-only transaction", async () => {
    const db = await makeDb();
    const adapter = new PostgresAdapter(db);
    await adapter.serverVersion();
    await expect(db.query("INSERT INTO orgs (name) VALUES ('x')")).rejects.toThrow(/read-only/);
  });

  it("detects a missing foreign key index from the live schema", async () => {
    const adapter = new PostgresAdapter(await makeDb());
    const { findings } = await analyzeMigrations({
      dialect: "postgres",
      databaseSchema: await adapter.inspectSchema(),
      migrations: [
        file(
          "001_fk.sql",
          "ALTER TABLE users ADD CONSTRAINT fk2 FOREIGN KEY (org_id) REFERENCES orgs (id) NOT VALID;",
        ),
      ],
    });
    expect(findings.map((f) => f.ruleId)).toContain("MG021");
  });
});

describe("connection handling", () => {
  it("rejects URLs whose scheme does not match the dialect", async () => {
    await expect(connect("mysql://u:p@localhost/db", "postgres")).rejects.toMatchObject({
      code: "MG_DB_DIALECT_MISMATCH",
    });
  });

  it("reports connection failures without leaking the password", async () => {
    const err = await connect("postgres://admin:hunter2@127.0.0.1:1/db", "postgres").catch(
      (e: Error) => e,
    );
    expect(err).toMatchObject({ code: "MG_DB_CONNECTION_FAILED" });
    expect(String((err as Error).message)).not.toContain("hunter2");
  }, 60_000); // bounded by the adapter's 10s connect timeout; headroom for slow CI machines

  it.skipIf(!process.env.DATABASE_URL)(
    "inspects a real PostgreSQL server from DATABASE_URL",
    async () => {
      const adapter = await connect(process.env.DATABASE_URL!, "postgres");
      const schema = await adapter.inspectSchema();
      expect(schema.source).toBe("database");
      await adapter.close();
    },
  );

  it.skipIf(!process.env.MYSQL_URL)("inspects a real MySQL server from MYSQL_URL", async () => {
    const adapter = await connect(process.env.MYSQL_URL!, "mysql");
    const schema = await adapter.inspectSchema();
    expect(schema.source).toBe("database");
    expect((await adapter.serverVersion()).major).toBeGreaterThan(0);
    await adapter.close();
  });
});
