import { OJError } from "@oj-labs/shared";
import type { Dialect } from "../core/types.js";
import type { DatabaseAdapter } from "./types.js";

export * from "./types.js";
export { PostgresAdapter, connectPostgres, type PgQueryable } from "./postgres.js";
export { MysqlAdapter, connectMysql, type MysqlQueryable } from "./mysql.js";
export { SqliteAdapter, connectSqlite, type SqliteDatabase } from "./sqlite.js";

/** Connects using a URL. The scheme must agree with the configured dialect. */
export async function connect(url: string, dialect: Dialect): Promise<DatabaseAdapter> {
  const scheme = /^([a-z0-9+]+):/i.exec(url)?.[1]?.toLowerCase();
  const expected: Record<Dialect, string[]> = {
    postgres: ["postgres", "postgresql"],
    mysql: ["mysql", "mariadb"],
    sqlite: ["sqlite", "file"],
  };
  if (scheme && !expected[dialect].includes(scheme)) {
    throw new OJError(
      "MG_DB_DIALECT_MISMATCH",
      `Database URL scheme "${scheme}:" does not match dialect "${dialect}".`,
    );
  }
  switch (dialect) {
    case "postgres":
      return (await import("./postgres.js")).connectPostgres(url);
    case "mysql":
      return (await import("./mysql.js")).connectMysql(url);
    case "sqlite": {
      const path = url.replace(/^(sqlite|file):(\/\/)?/i, "");
      return (await import("./sqlite.js")).connectSqlite(path);
    }
  }
}
