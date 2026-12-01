import { OJError, redactUrlCredentials } from "@oj-labs/shared";
import { SchemaModel } from "../core/schema.js";
import { HISTORY_TABLES, type DatabaseAdapter, type MigrationHistory } from "./types.js";

type Row = Record<string, unknown>;

/** Structural type for a mysql2/promise Connection or Pool. */
export interface MysqlQueryable {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
  end(): Promise<void>;
}

const get = (r: Row, key: string) => r[key] ?? r[key.toUpperCase()];

export class MysqlAdapter implements DatabaseAdapter {
  readonly dialect = "mysql" as const;
  private readonly ready: Promise<void>;

  constructor(private readonly conn: MysqlQueryable) {
    this.ready = conn.query("SET SESSION TRANSACTION READ ONLY").then(() => undefined);
  }

  private async q(sql: string, params: unknown[] = []): Promise<Row[]> {
    await this.ready;
    const [rows] = await this.conn.query(sql, params);
    return Array.isArray(rows) ? (rows as Row[]) : [];
  }

  async serverVersion() {
    const [row] = await this.q("SELECT VERSION() AS v");
    const raw = String(row?.v ?? "");
    return { raw, major: Number.parseInt(raw, 10) || 0 };
  }

  async inspectSchema(): Promise<SchemaModel> {
    const schema = new SchemaModel();
    schema.source = "database";
    const columns = await this.q(
      `SELECT c.TABLE_NAME, c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE, c.COLUMN_DEFAULT, c.EXTRA
         FROM information_schema.COLUMNS c
         JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
        WHERE c.TABLE_SCHEMA = DATABASE() AND t.TABLE_TYPE = 'BASE TABLE'
        ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`,
    );
    for (const r of columns) {
      const key = String(get(r, "TABLE_NAME")).toLowerCase();
      let t = schema.tables.get(key);
      if (!t) {
        t = { name: key, columns: new Map(), indexes: [], foreignKeys: [] };
        schema.tables.set(key, t);
      }
      const name = String(get(r, "COLUMN_NAME")).toLowerCase();
      t.columns.set(name, {
        name,
        dataType: String(get(r, "COLUMN_TYPE")).toUpperCase(),
        notNull: get(r, "IS_NULLABLE") === "NO",
        hasDefault:
          get(r, "COLUMN_DEFAULT") !== null ||
          /auto_increment/i.test(String(get(r, "EXTRA") ?? "")),
      });
    }
    const stats = await this.q(
      `SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
    );
    const grouped = new Map<string, { table: string; unique: boolean; columns: string[] }>();
    for (const r of stats) {
      const table = String(get(r, "TABLE_NAME")).toLowerCase();
      const name = String(get(r, "INDEX_NAME")).toLowerCase();
      const k = `${table}\u0000${name}`;
      const g = grouped.get(k) ?? {
        table,
        unique: Number(get(r, "NON_UNIQUE")) === 0,
        columns: [],
      };
      g.columns.push(String(get(r, "COLUMN_NAME")).toLowerCase());
      grouped.set(k, g);
    }
    for (const [k, g] of grouped) {
      const name = k.split("\u0000")[1]!;
      schema.tables.get(g.table)?.indexes.push({ name, columns: g.columns, unique: g.unique });
      schema.indexNames.set(name, g.table);
    }
    const fks = await this.q(
      `SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
        ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
    );
    const fkGroups = new Map<
      string,
      { table: string; name: string; ref: string; from: string[]; to: string[] }
    >();
    for (const r of fks) {
      const table = String(get(r, "TABLE_NAME")).toLowerCase();
      const name = String(get(r, "CONSTRAINT_NAME")).toLowerCase();
      const k = `${table}\u0000${name}`;
      const g = fkGroups.get(k) ?? {
        table,
        name,
        ref: String(get(r, "REFERENCED_TABLE_NAME")).toLowerCase(),
        from: [],
        to: [],
      };
      g.from.push(String(get(r, "COLUMN_NAME")).toLowerCase());
      g.to.push(String(get(r, "REFERENCED_COLUMN_NAME")).toLowerCase());
      fkGroups.set(k, g);
    }
    for (const g of fkGroups.values()) {
      schema.tables
        .get(g.table)
        ?.foreignKeys.push({
          name: g.name,
          columns: g.from,
          referencesTable: g.ref,
          referencesColumns: g.to,
        });
    }
    const sizes = await this.q(
      `SELECT TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`,
    );
    for (const r of sizes) {
      const t = schema.tables.get(String(get(r, "TABLE_NAME")).toLowerCase());
      const n = Number(get(r, "TABLE_ROWS"));
      if (t && n > 0) t.rowEstimate = n;
    }
    return schema;
  }

  async migrationHistory(table?: string): Promise<MigrationHistory | undefined> {
    const candidates = table
      ? [
          HISTORY_TABLES.find((h) => h.table === table) ?? {
            table,
            tool: "custom",
            column: "version",
          },
        ]
      : HISTORY_TABLES;
    for (const h of candidates) {
      const exists = await this.q(
        "SELECT 1 AS ok FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
        [h.table],
      );
      if (!exists.length) continue;
      const q = (id: string) => `\`${id.replace(/`/g, "``")}\``;
      const rows = await this.q(
        `SELECT CAST(${q(h.column)} AS CHAR) AS id FROM ${q(h.table)}${h.filter ? ` WHERE ${h.filter}` : ""}`,
      );
      return { table: h.table, tool: h.tool, applied: rows.map((r) => ({ id: String(r.id) })) };
    }
    return undefined;
  }

  async close() {
    await this.conn.end();
  }
}

export async function connectMysql(url: string): Promise<MysqlAdapter> {
  let mysql: typeof import("mysql2/promise");
  try {
    mysql = await import("mysql2/promise");
  } catch {
    throw new OJError("MG_DRIVER_MISSING", "MySQL support requires the `mysql2` package.", {
      hint: "npm install --save-dev mysql2",
    });
  }
  try {
    // mysql2 is CommonJS; depending on the loader the API is on the namespace or on `default`.
    const api = (mysql as unknown as { default?: typeof mysql }).default ?? mysql;
    const conn = await api.createConnection({ uri: url, connectTimeout: 15_000 });
    return new MysqlAdapter(conn as unknown as MysqlQueryable);
  } catch (err) {
    throw new OJError(
      "MG_DB_CONNECTION_FAILED",
      `Could not connect to MySQL: ${redactUrlCredentials((err as Error).message)}`,
    );
  }
}
