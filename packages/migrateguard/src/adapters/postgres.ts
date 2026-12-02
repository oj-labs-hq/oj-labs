import { OJError, redactUrlCredentials } from "@oj-labs/shared";
import { SchemaModel } from "../core/schema.js";
import { HISTORY_TABLES, type DatabaseAdapter, type MigrationHistory } from "./types.js";

type Row = Record<string, unknown>;

/** Anything with a pg-compatible `query` method: `pg.Client`, `pg.Pool`, or PGlite. */
export interface PgQueryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }>;
  end?: () => Promise<void>;
  close?: () => Promise<void>;
}

const tableKey = (schema: string, table: string) =>
  (schema === "public" ? table : `${schema}.${table}`).toLowerCase();
const cols = (v: unknown) =>
  String(v ?? "")
    .split(",")
    .filter(Boolean)
    .map((c) => c.toLowerCase());

export class PostgresAdapter implements DatabaseAdapter {
  readonly dialect = "postgres" as const;
  private readonly ready: Promise<void>;

  constructor(private readonly client: PgQueryable) {
    // Every statement after this runs in a read-only transaction; writes are rejected by the server.
    this.ready = client
      .query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
      .then(() => undefined);
  }

  private async q(sql: string, params: unknown[] = []): Promise<Row[]> {
    await this.ready;
    return (await this.client.query(sql, params)).rows;
  }

  async serverVersion() {
    const [row] = await this.q("SHOW server_version");
    const raw = String(row?.server_version ?? "");
    return { raw, major: Number.parseInt(raw, 10) || 0 };
  }

  async inspectSchema(): Promise<SchemaModel> {
    const schema = new SchemaModel();
    schema.source = "database";
    const excluded = "('pg_catalog','information_schema','pg_toast')";

    const columns = await this.q(
      `SELECT c.table_schema, c.table_name, c.column_name, c.data_type, c.is_nullable, c.column_default
         FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE t.table_type = 'BASE TABLE' AND c.table_schema NOT IN ${excluded}
        ORDER BY c.table_schema, c.table_name, c.ordinal_position`,
    );
    for (const r of columns) {
      const key = tableKey(String(r.table_schema), String(r.table_name));
      let t = schema.tables.get(key);
      if (!t) {
        t = { name: key, columns: new Map(), indexes: [], foreignKeys: [] };
        schema.tables.set(key, t);
      }
      const name = String(r.column_name).toLowerCase();
      t.columns.set(name, {
        name,
        dataType: String(r.data_type).toUpperCase(),
        notNull: r.is_nullable === "NO",
        hasDefault: r.column_default !== null && r.column_default !== undefined,
      });
    }

    const indexes = await this.q(
      `SELECT n.nspname AS schema_name, t.relname AS table_name, i.relname AS index_name, ix.indisunique AS is_unique,
              array_to_string(ARRAY(
                SELECT a.attname FROM unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum ORDER BY k.ord), ',') AS columns
         FROM pg_index ix
         JOIN pg_class t ON t.oid = ix.indrelid
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname NOT IN ${excluded} AND ix.indpred IS NULL`,
    );
    for (const r of indexes) {
      const key = tableKey(String(r.schema_name), String(r.table_name));
      const t = schema.tables.get(key);
      const name = String(r.index_name).toLowerCase();
      schema.indexNames.set(name, key);
      t?.indexes.push({ name, columns: cols(r.columns), unique: r.is_unique === true });
    }

    const fks = await this.q(
      `SELECT n.nspname AS schema_name, cl.relname AS table_name, con.conname AS name,
              rn.nspname AS ref_schema, rcl.relname AS ref_table,
              array_to_string(ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum ORDER BY k.ord), ',') AS columns,
              array_to_string(ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum ORDER BY k.ord), ',') AS ref_columns
         FROM pg_constraint con
         JOIN pg_class cl ON cl.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = cl.relnamespace
         JOIN pg_class rcl ON rcl.oid = con.confrelid
         JOIN pg_namespace rn ON rn.oid = rcl.relnamespace
        WHERE con.contype = 'f' AND n.nspname NOT IN ${excluded}`,
    );
    for (const r of fks) {
      schema.tables.get(tableKey(String(r.schema_name), String(r.table_name)))?.foreignKeys.push({
        name: String(r.name).toLowerCase(),
        columns: cols(r.columns),
        referencesTable: tableKey(String(r.ref_schema), String(r.ref_table)),
        referencesColumns: cols(r.ref_columns),
      });
    }

    const sizes = await this.q(
      `SELECT n.nspname AS schema_name, c.relname AS table_name, c.reltuples AS estimate
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ${excluded}`,
    );
    for (const r of sizes) {
      const t = schema.tables.get(tableKey(String(r.schema_name), String(r.table_name)));
      const estimate = Number(r.estimate);
      // reltuples is -1 (PG14+) or 0 when the table has never been analysed: treat as unknown.
      if (t && estimate > 0) t.rowEstimate = estimate;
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
      const [exists] = await this.q("SELECT to_regclass($1) IS NOT NULL AS present", [
        `"${h.table.replace(/"/g, '""')}"`,
      ]);
      if (!exists?.present) continue;
      // Identifiers come from the fixed list above or a validated config value, never user SQL.
      const rows = await this.q(
        `SELECT "${h.column}"::text AS id FROM "${h.table.replace(/"/g, '""')}"${h.filter ? ` WHERE ${h.filter}` : ""}`,
      );
      return { table: h.table, tool: h.tool, applied: rows.map((r) => ({ id: String(r.id) })) };
    }
    return undefined;
  }

  async close() {
    await (this.client.end?.() ?? this.client.close?.());
  }
}

export async function connectPostgres(url: string): Promise<PostgresAdapter> {
  let pg: typeof import("pg");
  try {
    pg = await import("pg");
  } catch {
    throw new OJError("MG_DRIVER_MISSING", "PostgreSQL support requires the `pg` package.", {
      hint: "npm install --save-dev pg",
    });
  }
  const Client = pg.default?.Client ?? pg.Client;
  // default_transaction_read_only makes the server reject writes even if a bug tried one.
  const client = new Client({
    connectionString: url,
    options: "-c default_transaction_read_only=on",
    statement_timeout: 30_000,
    // Fail fast when the server is unreachable instead of waiting on OS-level TCP retries.
    connectionTimeoutMillis: 10_000,
  });
  try {
    await client.connect();
  } catch (err) {
    throw new OJError(
      "MG_DB_CONNECTION_FAILED",
      `Could not connect to PostgreSQL: ${redactUrlCredentials((err as Error).message)}`,
      {
        hint: "Check that the database is reachable and the URL environment variable is correct.",
      },
    );
  }
  return new PostgresAdapter(client as unknown as PgQueryable);
}
