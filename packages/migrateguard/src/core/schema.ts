import type { ColumnDef, Statement } from "../sql/ast.js";

export interface ColumnModel {
  name: string;
  dataType: string;
  notNull: boolean;
  hasDefault: boolean;
}

export interface IndexModel {
  name?: string;
  columns: string[];
  unique: boolean;
}

export interface ForeignKeyModel {
  name?: string;
  columns: string[];
  referencesTable: string;
  referencesColumns: string[];
}

export interface TableModel {
  name: string;
  columns: Map<string, ColumnModel>;
  indexes: IndexModel[];
  foreignKeys: ForeignKeyModel[];
  /** Approximate row count from database statistics, when known. */
  rowEstimate?: number;
  /** Migration file that created the table, when known. */
  createdIn?: string;
}

export type SchemaSource = "empty" | "migrations" | "database";

const toColumn = (c: ColumnDef): ColumnModel => ({
  name: c.name,
  dataType: c.dataType,
  notNull: c.notNull,
  hasDefault: c.hasDefault,
});

/**
 * An in-memory model of the database schema, built either by replaying migrations or from a
 * live database inspection. Rules use it to answer questions like "does this table already
 * exist?" or "is there an index covering this foreign key?".
 */
export class SchemaModel {
  readonly tables = new Map<string, TableModel>();
  readonly indexNames = new Map<string, string>(); // index name → table
  source: SchemaSource = "empty";

  clone(): SchemaModel {
    const copy = new SchemaModel();
    copy.source = this.source;
    for (const [k, t] of this.tables) {
      copy.tables.set(k, {
        ...t,
        columns: new Map([...t.columns].map(([ck, c]) => [ck, { ...c }])),
        indexes: t.indexes.map((i) => ({ ...i, columns: [...i.columns] })),
        foreignKeys: t.foreignKeys.map((f) => ({
          ...f,
          columns: [...f.columns],
          referencesColumns: [...f.referencesColumns],
        })),
      });
    }
    for (const [k, v] of this.indexNames) copy.indexNames.set(k, v);
    return copy;
  }

  hasTable(name: string): boolean {
    return this.tables.has(name);
  }

  table(name: string): TableModel | undefined {
    return this.tables.get(name);
  }

  hasColumn(table: string, column: string): boolean {
    return this.tables.get(table)?.columns.has(column) ?? false;
  }

  /** True when an index's leading columns cover `columns` in order (prefix match). */
  hasCoveringIndex(table: string, columns: string[]): boolean {
    const t = this.tables.get(table);
    if (!t) return false;
    return t.indexes.some((idx) => columns.every((c, i) => idx.columns[i] === c));
  }

  /** Applies a parsed statement to the model. Unknown statements are ignored. */
  apply(stmt: Statement, migrationPath?: string): void {
    switch (stmt.kind) {
      case "create_table": {
        if (stmt.temporary) return;
        if (stmt.ifNotExists && this.tables.has(stmt.table)) return;
        const t: TableModel = {
          name: stmt.table,
          columns: new Map(stmt.columns.map((c) => [c.name, toColumn(c)])),
          indexes: [],
          foreignKeys: [],
          createdIn: migrationPath,
        };
        const pk = stmt.columns.filter((c) => c.primaryKey).map((c) => c.name);
        if (pk.length) t.indexes.push({ name: `${stmt.table}_pkey`, columns: pk, unique: true });
        for (const c of stmt.columns)
          if (c.unique) t.indexes.push({ columns: [c.name], unique: true });
        for (const con of stmt.constraints) this.applyConstraint(t, con);
        this.tables.set(stmt.table, t);
        return;
      }
      case "drop_table":
        for (const name of stmt.tables) this.tables.delete(name);
        return;
      case "rename_table":
        for (const r of stmt.renames) this.renameTable(r.from, r.to);
        return;
      case "create_index": {
        const t = this.tables.get(stmt.table);
        if (!t) return;
        if (stmt.partial) {
          // Partial indexes do not reliably cover lookups; record by name only.
          if (stmt.name) this.indexNames.set(stmt.name, stmt.table);
          return;
        }
        t.indexes.push({ name: stmt.name, columns: stmt.columns, unique: stmt.unique });
        if (stmt.name) this.indexNames.set(stmt.name, stmt.table);
        return;
      }
      case "drop_index":
        for (const name of stmt.names) {
          const tableName = stmt.table ?? this.indexNames.get(name);
          const t = tableName ? this.tables.get(tableName) : undefined;
          if (t) t.indexes = t.indexes.filter((i) => i.name !== name);
          this.indexNames.delete(name);
        }
        return;
      case "alter_table": {
        let t = this.tables.get(stmt.table);
        if (!t) return;
        for (const a of stmt.actions) {
          switch (a.type) {
            case "add_column":
              t.columns.set(a.column.name, toColumn(a.column));
              if (a.column.references) {
                t.foreignKeys.push({
                  columns: [a.column.name],
                  referencesTable: a.column.references.table,
                  referencesColumns: a.column.references.columns,
                });
              }
              if (a.column.unique || a.column.primaryKey)
                t.indexes.push({ columns: [a.column.name], unique: true });
              break;
            case "drop_column":
              t.columns.delete(a.column);
              t.indexes = t.indexes.filter((i) => !i.columns.includes(a.column));
              t.foreignKeys = t.foreignKeys.filter((f) => !f.columns.includes(a.column));
              break;
            case "rename_column": {
              const col = t.columns.get(a.from);
              if (col) {
                t.columns.delete(a.from);
                t.columns.set(a.to, { ...col, name: a.to });
              }
              t.indexes = t.indexes.map((i) => ({
                ...i,
                columns: i.columns.map((c) => (c === a.from ? a.to : c)),
              }));
              t.foreignKeys = t.foreignKeys.map((f) => ({
                ...f,
                columns: f.columns.map((c) => (c === a.from ? a.to : c)),
              }));
              break;
            }
            case "alter_column_type": {
              const col = t.columns.get(a.column);
              if (col) col.dataType = a.dataType;
              break;
            }
            case "set_not_null": {
              const col = t.columns.get(a.column);
              if (col) col.notNull = true;
              break;
            }
            case "drop_not_null": {
              const col = t.columns.get(a.column);
              if (col) col.notNull = false;
              break;
            }
            case "set_default": {
              const col = t.columns.get(a.column);
              if (col) col.hasDefault = true;
              break;
            }
            case "drop_default": {
              const col = t.columns.get(a.column);
              if (col) col.hasDefault = false;
              break;
            }
            case "modify_column":
              t.columns.set(a.column.name, toColumn(a.column));
              break;
            case "change_column":
              t.columns.delete(a.from);
              t.columns.set(a.column.name, toColumn(a.column));
              break;
            case "add_constraint":
              this.applyConstraint(t, a.constraint);
              break;
            case "drop_constraint":
              t.foreignKeys = t.foreignKeys.filter((f) => f.name !== a.name);
              t.indexes = t.indexes.filter((i) => i.name !== a.name);
              break;
            case "drop_index":
              t.indexes = t.indexes.filter((i) => i.name !== a.name);
              break;
            case "rename_table":
              this.renameTable(t.name, a.to);
              t = this.tables.get(a.to)!;
              break;
            default:
              break;
          }
        }
        return;
      }
      default:
        return;
    }
  }

  private applyConstraint(
    t: TableModel,
    con: {
      type: string;
      name?: string;
      columns: string[];
      references?: { table: string; columns: string[] };
    },
  ) {
    if (con.type === "foreign_key" && con.references) {
      t.foreignKeys.push({
        name: con.name,
        columns: con.columns,
        referencesTable: con.references.table,
        referencesColumns: con.references.columns,
      });
    } else if (con.type === "primary_key" || con.type === "unique" || con.type === "index") {
      if (con.columns.length)
        t.indexes.push({ name: con.name, columns: con.columns, unique: con.type !== "index" });
    }
  }

  private renameTable(from: string, to: string) {
    const t = this.tables.get(from);
    if (!t) return;
    this.tables.delete(from);
    t.name = to;
    this.tables.set(to, t);
    for (const other of this.tables.values()) {
      for (const fk of other.foreignKeys) if (fk.referencesTable === from) fk.referencesTable = to;
    }
    for (const [idx, table] of this.indexNames) if (table === from) this.indexNames.set(idx, to);
  }
}
