import { describe, expect, it } from "vitest";
import { tokenize } from "../src/sql/lexer.js";
import { parseStatement } from "../src/sql/parser.js";
import { splitStatements } from "../src/sql/splitter.js";
import type { Dialect } from "../src/core/types.js";

const parse = (sql: string, dialect: Dialect = "postgres") =>
  splitStatements(sql, dialect).statements.map((s) => parseStatement(s, dialect));

describe("lexer", () => {
  it("keeps semicolons inside strings, comments and dollar quotes out of the token stream", () => {
    const sql = `
      INSERT INTO notes (body) VALUES ('a; b ''quoted''');
      -- comment; with semicolon
      /* block; /* nested; */ still comment */
      CREATE FUNCTION f() RETURNS void AS $body$ BEGIN PERFORM 1; END; $body$ LANGUAGE plpgsql;
    `;
    const { statements, errors } = splitStatements(sql, "postgres");
    expect(errors).toEqual([]);
    expect(statements).toHaveLength(2);
    expect(statements[1]!.text).toContain("$body$");
  });

  it("reports unterminated strings with a line number", () => {
    const { errors } = tokenize("SELECT 1;\nSELECT 'oops;", "postgres");
    expect(errors[0]).toMatchObject({ message: "Unterminated string literal", line: 2 });
  });

  it("handles MySQL backticks, # comments and backslash escapes", () => {
    const { tokens, errors } = tokenize(
      "ALTER TABLE `order` ADD `note` TEXT DEFAULT 'it\\'s'; # trailing",
      "mysql",
    );
    expect(errors).toEqual([]);
    expect(tokens.filter((t) => t.type === "quoted").map((t) => t.value)).toEqual([
      "order",
      "note",
    ]);
    expect(tokens.find((t) => t.type === "string")?.value).toBe("it's");
  });

  it("tracks line numbers across multi-line statements", () => {
    const { statements } = splitStatements(
      "\n\nCREATE TABLE a (\n  id int\n);\n\nDROP TABLE a;",
      "postgres",
    );
    expect(statements.map((s) => [s.startLine, s.endLine])).toEqual([
      [3, 5],
      [7, 7],
    ]);
  });
});

describe("splitter", () => {
  it("keeps SQLite trigger bodies together", () => {
    const sql = `CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET n = n + 1; INSERT INTO log VALUES (1); END; DROP TABLE x;`;
    const { statements } = splitStatements(sql, "sqlite");
    expect(statements).toHaveLength(2);
    expect(statements[0]!.text).toMatch(/END$/);
  });

  it("honours MySQL DELIMITER directives", () => {
    const sql = [
      "DELIMITER $$",
      "CREATE PROCEDURE p() BEGIN",
      "  IF 1 THEN SELECT 1; END IF;",
      "END$$",
      "DELIMITER ;",
      "DROP TABLE t;",
    ].join("\n");
    const { statements } = splitStatements(sql, "mysql");
    expect(statements.map((s) => s.tokens[0]!.value)).toEqual(["CREATE", "DROP"]);
    expect(statements[1]!.startLine).toBe(6);
  });

  it("detects unbalanced parentheses", () => {
    expect(splitStatements("CREATE TABLE a (id int;", "postgres").errors[0]?.message).toBe(
      "Unbalanced parentheses",
    );
  });
});

describe("parser", () => {
  it("parses CREATE TABLE with inline and table-level constraints", () => {
    const [stmt] = parse(`CREATE TABLE IF NOT EXISTS public.orders (
      id bigserial PRIMARY KEY,
      user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      total numeric(10, 2) DEFAULT 0 NOT NULL,
      status varchar(20),
      CONSTRAINT orders_status_check CHECK (status IN ('a', 'b')),
      FOREIGN KEY (status) REFERENCES statuses (code)
    )`);
    expect(stmt).toMatchObject({ kind: "create_table", table: "orders", ifNotExists: true });
    if (stmt?.kind !== "create_table") throw new Error();
    expect(stmt.columns.map((c) => c.name)).toEqual(["id", "user_id", "total", "status"]);
    expect(stmt.columns[0]).toMatchObject({ primaryKey: true, notNull: true });
    expect(stmt.columns[1]).toMatchObject({
      notNull: true,
      references: { table: "users", columns: ["id"] },
    });
    expect(stmt.columns[2]).toMatchObject({
      dataType: "NUMERIC(10,2)",
      hasDefault: true,
      notNull: true,
    });
    expect(stmt.constraints.filter((c) => c.type === "foreign_key").map((c) => c.columns)).toEqual([
      ["status"],
      ["user_id"],
    ]);
  });

  it("parses multi-action ALTER TABLE", () => {
    const [stmt] = parse(`ALTER TABLE users
      ADD COLUMN email text NOT NULL,
      DROP COLUMN IF EXISTS legacy CASCADE,
      ALTER COLUMN name TYPE varchar(100) USING name::varchar,
      ALTER COLUMN age SET NOT NULL,
      RENAME COLUMN fullname TO full_name,
      ADD CONSTRAINT fk_org FOREIGN KEY (org_id) REFERENCES orgs (id) NOT VALID`);
    if (stmt?.kind !== "alter_table") throw new Error();
    expect(stmt.actions.map((a) => a.type)).toEqual([
      "add_column",
      "drop_column",
      "alter_column_type",
      "set_not_null",
      "rename_column",
      "add_constraint",
    ]);
    expect(stmt.actions[1]).toMatchObject({ column: "legacy", ifExists: true, cascade: true });
    expect(stmt.actions[2]).toMatchObject({ dataType: "VARCHAR(100)", using: true });
    expect(stmt.actions[5]).toMatchObject({
      constraint: { type: "foreign_key", notValid: true, references: { table: "orgs" } },
    });
  });

  it("detects volatile defaults and serial columns", () => {
    const [a, b, c] = parse(`
      ALTER TABLE t ADD COLUMN id uuid DEFAULT gen_random_uuid();
      ALTER TABLE t ADD COLUMN created timestamptz DEFAULT now();
      ALTER TABLE t ADD COLUMN seq bigserial;`);
    const vol = (s: typeof a) =>
      s?.kind === "alter_table" && s.actions[0]?.type === "add_column"
        ? s.actions[0].column.volatileDefault
        : null;
    expect([vol(a), vol(b), vol(c)]).toEqual([true, false, true]);
  });

  it("parses indexes", () => {
    const [a, b] = parse(`
      CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx ON users USING btree (lower(email), id) WHERE deleted_at IS NULL;
      DROP INDEX CONCURRENTLY IF EXISTS idx, idx2;`);
    expect(a).toMatchObject({
      kind: "create_index",
      unique: true,
      concurrently: true,
      partial: true,
      table: "users",
    });
    expect(b).toMatchObject({ kind: "drop_index", names: ["idx", "idx2"], concurrently: true });
  });

  it("distinguishes UPDATE/DELETE with and without WHERE", () => {
    const [a, b, c] = parse(`
      UPDATE users SET active = (SELECT true WHERE 1 = 1);
      UPDATE users SET active = true WHERE id = 1;
      DELETE FROM sessions;`);
    expect(a).toMatchObject({ kind: "update", hasWhere: false });
    expect(b).toMatchObject({ kind: "update", hasWhere: true });
    expect(c).toMatchObject({ kind: "delete", table: "sessions", hasWhere: false });
  });

  it("parses MySQL MODIFY/CHANGE and ALGORITHM options", () => {
    const [stmt] = parse(
      "ALTER TABLE `users` MODIFY COLUMN `name` VARCHAR(255) NOT NULL, CHANGE `a` `b` INT, ALGORITHM=INPLACE, LOCK=NONE",
      "mysql",
    );
    if (stmt?.kind !== "alter_table") throw new Error();
    expect(stmt.actions.map((a) => a.type)).toEqual(["modify_column", "change_column"]);
    expect(stmt).toMatchObject({ algorithm: "INPLACE", lock: "NONE" });
  });

  it("keeps unknown statements for manual review", () => {
    const [stmt] = parse("VACUUM ANALYZE users");
    expect(stmt).toMatchObject({ kind: "unknown", keyword: "VACUUM" });
  });

  it("treats quoted identifiers and schema prefixes consistently", () => {
    const [stmt] = parse(`DROP TABLE IF EXISTS "public"."Users", main.other CASCADE`);
    expect(stmt).toMatchObject({
      kind: "drop_table",
      tables: ["users", "other"],
      ifExists: true,
      cascade: true,
    });
  });
});
