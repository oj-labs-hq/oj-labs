import { createRequire } from "node:module";
import { OJError } from "@oj-labs/shared";
import { SchemaModel } from "../core/schema.js";
import { HISTORY_TABLES, type DatabaseAdapter, type MigrationHistory } from "./types.js";

type Row = Record<string, unknown>;

/** Structural type matching `node:sqlite` DatabaseSync and better-sqlite3. */
export interface SqliteDatabase {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
  close(): void;
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

export class SqliteAdapter implements DatabaseAdapter {
  readonly dialect = "sqlite" as const;

  constructor(private readonly db: SqliteDatabase) {}

  private all(sql: string, ...params: unknown[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  async serverVersion() {
    const raw = String(this.all("SELECT sqlite_version() AS v")[0]?.v ?? "");
    const [maj = 0, min = 0] = raw.split(".").map(Number);
    // Encode as 3035 for 3.35 so rules can compare feature thresholds numerically.
    return { raw, major: maj * 1000 + min };
  }

  async inspectSchema(): Promise<SchemaModel> {
    const schema = new SchemaModel();
    schema.source = "database";
    const tables = this.all(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    for (const { name } of tables) {
      const tableName = String(name);
      const key = tableName.toLowerCase();
      const t = {
        name: key,
        columns: new Map(),
        indexes: [] as Array<{ name?: string; columns: string[]; unique: boolean }>,
        foreignKeys: [] as Array<{
          name?: string;
          columns: string[];
          referencesTable: string;
          referencesColumns: string[];
        }>,
        rowEstimate: undefined as number | undefined,
      };
      const pk: string[] = [];
      for (const c of this.all(`PRAGMA table_info(${quote(tableName)})`)) {
        const col = String(c.name).toLowerCase();
        t.columns.set(col, {
          name: col,
          dataType: String(c.type).toUpperCase(),
          notNull: c.notnull === 1 || Number(c.pk) > 0,
          hasDefault: c.dflt_value !== null,
        });
        if (Number(c.pk) > 0) pk[Number(c.pk) - 1] = col;
      }
      if (pk.length) t.indexes.push({ name: `${key}_pkey`, columns: pk, unique: true });
      for (const idx of this.all(`PRAGMA index_list(${quote(tableName)})`)) {
        if (Number(idx.partial) === 1) continue;
        const idxName = String(idx.name);
        const columns = this.all(`PRAGMA index_info(${quote(idxName)})`)
          .sort((a, b) => Number(a.seqno) - Number(b.seqno))
          .map((r) => String(r.name).toLowerCase());
        t.indexes.push({ name: idxName.toLowerCase(), columns, unique: Number(idx.unique) === 1 });
        schema.indexNames.set(idxName.toLowerCase(), key);
      }
      const fkGroups = new Map<number, { table: string; from: string[]; to: string[] }>();
      for (const fk of this.all(`PRAGMA foreign_key_list(${quote(tableName)})`)) {
        const id = Number(fk.id);
        const g = fkGroups.get(id) ?? { table: String(fk.table).toLowerCase(), from: [], to: [] };
        g.from.push(String(fk.from).toLowerCase());
        if (fk.to !== null) g.to.push(String(fk.to).toLowerCase());
        fkGroups.set(id, g);
      }
      for (const g of fkGroups.values())
        t.foreignKeys.push({ columns: g.from, referencesTable: g.table, referencesColumns: g.to });
      try {
        const stat = this.all("SELECT stat FROM sqlite_stat1 WHERE tbl = ? LIMIT 1", tableName)[0];
        const estimate = Number(String(stat?.stat ?? "").split(" ")[0]);
        if (estimate > 0) t.rowEstimate = estimate;
      } catch {
        // sqlite_stat1 only exists after ANALYZE; size stays unknown.
      }
      schema.tables.set(key, t);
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
      const exists = this.all(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?",
        h.table,
      );
      if (!exists.length) continue;
      const filter = h.filter?.replace(/= true/g, "= 1");
      const rows = this.all(
        `SELECT CAST(${quote(h.column)} AS TEXT) AS id FROM ${quote(h.table)}${filter ? ` WHERE ${filter}` : ""}`,
      );
      return { table: h.table, tool: h.tool, applied: rows.map((r) => ({ id: String(r.id) })) };
    }
    return undefined;
  }

  async close() {
    this.db.close();
  }
}

/** Opens a SQLite file read-only using Node's built-in driver (Node 22.5+). */
export async function connectSqlite(path: string): Promise<SqliteAdapter> {
  const require = createRequire(import.meta.url);
  let sqlite: typeof import("node:sqlite");
  try {
    sqlite = require("node:sqlite");
  } catch {
    throw new OJError(
      "MG_DRIVER_MISSING",
      "SQLite inspection requires Node.js 22.5 or newer (built-in node:sqlite).",
    );
  }
  try {
    return new SqliteAdapter(new sqlite.DatabaseSync(path, { readOnly: true }));
  } catch (err) {
    throw new OJError(
      "MG_DB_CONNECTION_FAILED",
      `Could not open SQLite database: ${(err as Error).message}`,
    );
  }
}
