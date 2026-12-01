import type { Colors } from "@oj-labs/shared";
import type { SchemaModel } from "./schema.js";

export type SchemaDifference =
  | { kind: "missing_table"; table: string; side: "database" | "migrations" }
  | { kind: "missing_column"; table: string; column: string; side: "database" | "migrations" }
  | { kind: "nullability"; table: string; column: string; migrations: boolean; database: boolean }
  | {
      kind: "missing_foreign_key";
      table: string;
      columns: string[];
      side: "database" | "migrations";
    };

export interface SchemaDiff {
  tablesCompared: number;
  differences: SchemaDifference[];
}

/**
 * Compares the schema produced by replaying migrations ("expected") with the live database
 * ("actual"). Types are not compared: catalogues report them in different spellings than DDL
 * (e.g. "character varying" vs VARCHAR(255)), which would bury real drift in noise.
 */
export function compareSchemas(
  expected: SchemaModel,
  actual: SchemaModel,
  options: { ignoreTables?: string[] } = {},
): SchemaDiff {
  const ignore = new Set((options.ignoreTables ?? []).map((t) => t.toLowerCase()));
  const differences: SchemaDifference[] = [];
  const names = new Set(
    [...expected.tables.keys(), ...actual.tables.keys()].filter((t) => !ignore.has(t)),
  );
  for (const table of [...names].sort()) {
    const e = expected.table(table);
    const a = actual.table(table);
    if (!a) {
      differences.push({ kind: "missing_table", table, side: "database" });
      continue;
    }
    if (!e) {
      differences.push({ kind: "missing_table", table, side: "migrations" });
      continue;
    }
    for (const col of e.columns.keys()) {
      if (!a.columns.has(col))
        differences.push({ kind: "missing_column", table, column: col, side: "database" });
    }
    for (const [col, ac] of a.columns) {
      const ec = e.columns.get(col);
      if (!ec) differences.push({ kind: "missing_column", table, column: col, side: "migrations" });
      else if (ec.notNull !== ac.notNull)
        differences.push({
          kind: "nullability",
          table,
          column: col,
          migrations: ec.notNull,
          database: ac.notNull,
        });
    }
    const key = (cols: string[]) => cols.join(",");
    const aFks = new Set(a.foreignKeys.map((f) => key(f.columns)));
    const eFks = new Set(e.foreignKeys.map((f) => key(f.columns)));
    for (const fk of e.foreignKeys)
      if (!aFks.has(key(fk.columns)))
        differences.push({
          kind: "missing_foreign_key",
          table,
          columns: fk.columns,
          side: "database",
        });
    for (const fk of a.foreignKeys)
      if (!eFks.has(key(fk.columns)))
        differences.push({
          kind: "missing_foreign_key",
          table,
          columns: fk.columns,
          side: "migrations",
        });
  }
  return { tablesCompared: names.size, differences };
}

export function formatSchemaDiff(diff: SchemaDiff, c: Colors): string {
  const lines = [`${c.bold("MigrateGuard")} ${c.dim("· schema comparison")}`, ""];
  if (diff.differences.length === 0) {
    lines.push(
      `${c.green("✔")} Database matches the schema produced by your migrations (${diff.tablesCompared} tables).`,
    );
    return lines.join("\n");
  }
  for (const d of diff.differences) {
    switch (d.kind) {
      case "missing_table":
        lines.push(
          d.side === "database"
            ? `${c.red("−")} table ${c.bold(d.table)} exists in migrations but not in the database`
            : `${c.yellow("+")} table ${c.bold(d.table)} exists in the database but not in migrations`,
        );
        break;
      case "missing_column":
        lines.push(
          d.side === "database"
            ? `${c.red("−")} column ${c.bold(`${d.table}.${d.column}`)} missing from the database`
            : `${c.yellow("+")} column ${c.bold(`${d.table}.${d.column}`)} not created by any migration`,
        );
        break;
      case "nullability":
        lines.push(
          `${c.yellow("~")} ${c.bold(`${d.table}.${d.column}`)} is ${d.database ? "NOT NULL" : "nullable"} in the database but ${d.migrations ? "NOT NULL" : "nullable"} in migrations`,
        );
        break;
      case "missing_foreign_key":
        lines.push(
          `${d.side === "database" ? c.red("−") : c.yellow("+")} foreign key ${c.bold(`${d.table}(${d.columns.join(", ")})`)} only in ${d.side === "database" ? "migrations" : "the database"}`,
        );
        break;
    }
  }
  lines.push("", `${diff.differences.length} difference(s) across ${diff.tablesCompared} tables.`);
  return lines.join("\n");
}
