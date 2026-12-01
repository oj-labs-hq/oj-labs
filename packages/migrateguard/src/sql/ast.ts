/**
 * The subset of SQL that matters for migration safety, as a typed AST. Statements that the
 * parser does not model are kept as `unknown` so rules can still flag them for manual review.
 */

export interface Location {
  line: number;
  endLine: number;
}

export interface ForeignKeyRef {
  table: string;
  columns: string[];
}

export interface ColumnDef {
  name: string;
  dataType: string;
  notNull: boolean;
  primaryKey: boolean;
  unique: boolean;
  hasDefault: boolean;
  defaultExpr?: string;
  /** Default calls a volatile function (random(), gen_random_uuid(), nextval()). */
  volatileDefault: boolean;
  generated: boolean;
  references?: ForeignKeyRef;
}

export interface TableConstraint {
  name?: string;
  type: "primary_key" | "foreign_key" | "unique" | "check" | "exclude" | "index";
  columns: string[];
  references?: ForeignKeyRef;
  notValid: boolean;
  usingIndex: boolean;
}

export type AlterAction =
  | { type: "add_column"; column: ColumnDef; ifNotExists: boolean }
  | { type: "drop_column"; column: string; ifExists: boolean; cascade: boolean }
  | { type: "alter_column_type"; column: string; dataType: string; using: boolean }
  | { type: "set_not_null"; column: string }
  | { type: "drop_not_null"; column: string }
  | { type: "set_default"; column: string; expr: string; volatile: boolean }
  | { type: "drop_default"; column: string }
  | { type: "rename_column"; from: string; to: string }
  | { type: "rename_table"; to: string }
  | { type: "add_constraint"; constraint: TableConstraint }
  | { type: "drop_constraint"; name: string; ifExists: boolean; cascade: boolean }
  | { type: "validate_constraint"; name: string }
  | { type: "modify_column"; column: ColumnDef }
  | { type: "change_column"; from: string; column: ColumnDef }
  | { type: "drop_index"; name: string }
  | { type: "other"; text: string };

export type Statement = Location &
  (
    | {
        kind: "create_table";
        table: string;
        ifNotExists: boolean;
        temporary: boolean;
        columns: ColumnDef[];
        constraints: TableConstraint[];
        asSelect: boolean;
      }
    | {
        kind: "alter_table";
        table: string;
        ifExists: boolean;
        actions: AlterAction[];
        /** MySQL ALGORITHM= / LOCK= clauses, upper-cased. */
        algorithm?: string;
        lock?: string;
      }
    | { kind: "drop_table"; tables: string[]; ifExists: boolean; cascade: boolean }
    | { kind: "truncate"; tables: string[]; cascade: boolean }
    | {
        kind: "create_index";
        name?: string;
        table: string;
        columns: string[];
        unique: boolean;
        concurrently: boolean;
        ifNotExists: boolean;
        partial: boolean;
      }
    | {
        kind: "drop_index";
        names: string[];
        table?: string;
        concurrently: boolean;
        ifExists: boolean;
      }
    | { kind: "rename_table"; renames: Array<{ from: string; to: string }> }
    | { kind: "update"; table: string; hasWhere: boolean }
    | { kind: "delete"; table: string; hasWhere: boolean }
    | { kind: "insert"; table: string }
    | { kind: "drop_schema"; objectType: "SCHEMA" | "DATABASE"; name: string; cascade: boolean }
    | { kind: "drop_other"; objectType: string; names: string[]; cascade: boolean }
    | { kind: "transaction"; op: "begin" | "commit" | "rollback" }
    | { kind: "set"; name: string; value: string }
    | { kind: "alter_type"; name: string; action: "add_value" | "rename_value" | "other" }
    | { kind: "create_other"; objectType: string; name?: string }
    | { kind: "unknown"; keyword: string }
  );

export type StatementKind = Statement["kind"];

export type StatementOf<K extends StatementKind> = Extract<Statement, { kind: K }>;
