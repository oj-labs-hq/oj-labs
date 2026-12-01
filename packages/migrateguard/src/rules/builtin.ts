import type { AlterAction, StatementOf } from "../sql/ast.js";
import type { ParsedStatement, Rule, RuleContext } from "../core/types.js";

/**
 * Built-in rules. Each rule is a small, pure function over the parsed migration and the schema
 * state that preceded it. IDs are stable forever; retired rules keep their number.
 */

type Alter = StatementOf<"alter_table">;

function* alterActions(
  ctx: RuleContext,
): Generator<{ stmt: ParsedStatement; ast: Alter; action: AlterAction }> {
  for (const stmt of ctx.migration.statements) {
    if (stmt.ast.kind !== "alter_table") continue;
    for (const action of stmt.ast.actions) yield { stmt, ast: stmt.ast, action };
  }
}

function* statementsOf<K extends ParsedStatement["ast"]["kind"]>(
  ctx: RuleContext,
  kind: K,
): Generator<{ stmt: ParsedStatement; ast: StatementOf<K> }> {
  for (const stmt of ctx.migration.statements) {
    if (stmt.ast.kind === kind) yield { stmt, ast: stmt.ast as StatementOf<K> };
  }
}

/** True if the table existed before this point and was not created in the same migration. */
const isExisting = (ctx: RuleContext, table: string, line: number) => !ctx.isNewTable(table, line);

const hasExplicitTransaction = (ctx: RuleContext) =>
  ctx.migration.statements.some((s) => s.ast.kind === "transaction" && s.ast.op === "begin");

export const dropColumn: Rule = {
  id: "MG001",
  name: "drop-column",
  title: "Dropping a column deletes its data",
  severity: "critical",
  confidence: "confirmed",
  explanation:
    "DROP COLUMN permanently removes the column and every value stored in it. Application code that still reads or writes the column will also fail as soon as the migration runs.",
  impact: "Irreversible data loss; errors in any deployed code that references the column.",
  remediation:
    "Use an expand/contract rollout: stop reading and writing the column, deploy, back up or copy the data if it is still needed, then drop it in a later migration. Suppress with `-- migrateguard-disable-next-line MG001` once that is done.",
  check(ctx) {
    for (const { stmt, ast, action } of alterActions(ctx)) {
      if (action.type !== "drop_column") continue;
      if (!isExisting(ctx, ast.table, stmt.ast.line)) continue;
      ctx.report(stmt, {
        message: `Dropping column "${ast.table}.${action.column}" without a data preservation strategy.`,
      });
    }
  },
};

export const dropTable: Rule = {
  id: "MG002",
  name: "drop-table",
  title: "Dropping a table deletes all of its rows",
  severity: "critical",
  confidence: "confirmed",
  explanation:
    "DROP TABLE removes the table, its rows, indexes, triggers and (with CASCADE) dependent objects.",
  impact: "Irreversible data loss and failures in any code that still queries the table.",
  remediation:
    "Rename the table to a deprecated name first and drop it in a later release once nothing reads it, or take and verify a backup before dropping.",
  check(ctx) {
    for (const { stmt, ast } of statementsOf(ctx, "drop_table")) {
      for (const table of ast.tables) {
        if (!isExisting(ctx, table, stmt.ast.line)) continue;
        ctx.report(stmt, { message: `Dropping table "${table}".` });
      }
    }
  },
};

export const truncate: Rule = {
  id: "MG003",
  name: "truncate-table",
  title: "TRUNCATE deletes every row",
  severity: "critical",
  confidence: "confirmed",
  explanation:
    "TRUNCATE removes all rows without firing row-level triggers and cannot be filtered.",
  impact: "Irreversible data loss for the whole table.",
  remediation: "Move data cleanup out of schema migrations into an audited, reversible data job.",
  check(ctx) {
    for (const { stmt, ast } of statementsOf(ctx, "truncate")) {
      ctx.report(stmt, { message: `Truncating ${ast.tables.map((t) => `"${t}"`).join(", ")}.` });
    }
  },
};

export const unboundedDml: Rule = {
  id: "MG004",
  name: "unbounded-data-change",
  title: "UPDATE or DELETE without a WHERE clause",
  severity: "critical",
  confidence: "confirmed",
  explanation:
    "An UPDATE or DELETE without WHERE touches every row in the table in a single transaction.",
  impact: "Overwrites or deletes all rows; long-running locks and replication lag on large tables.",
  remediation:
    "Add a WHERE clause. For intentional backfills, batch the change (e.g. by primary key ranges) in a separate data migration.",
  check(ctx) {
    for (const stmt of ctx.migration.statements) {
      const ast = stmt.ast;
      if ((ast.kind === "update" || ast.kind === "delete") && !ast.hasWhere) {
        if (!isExisting(ctx, ast.table, ast.line)) continue;
        ctx.report(stmt, {
          message: `${ast.kind.toUpperCase()} on "${ast.table}" affects every row.`,
          severity: ast.kind === "delete" ? "critical" : "error",
        });
      }
    }
  },
};

export const renameColumn: Rule = {
  id: "MG005",
  name: "rename-column",
  title: "Renaming a column breaks code that is still running",
  severity: "error",
  confidence: "confirmed",
  explanation:
    "During a deploy, old application instances keep using the old column name until they are replaced. A rename makes their queries fail immediately.",
  impact: "Errors for in-flight requests and any service or report that uses the old name.",
  remediation:
    "Add the new column, write to both, backfill, switch reads, then drop the old column in a later migration. Alternatively, create a view exposing the old name during the transition.",
  check(ctx) {
    for (const { stmt, ast, action } of alterActions(ctx)) {
      const rename =
        action.type === "rename_column"
          ? { from: action.from, to: action.to }
          : action.type === "change_column" && action.from !== action.column.name
            ? { from: action.from, to: action.column.name }
            : undefined;
      if (!rename || !isExisting(ctx, ast.table, stmt.ast.line)) continue;
      ctx.report(stmt, {
        message: `Renaming column "${ast.table}.${rename.from}" to "${rename.to}".`,
      });
    }
  },
};

export const renameTable: Rule = {
  id: "MG006",
  name: "rename-table",
  title: "Renaming a table breaks code that is still running",
  severity: "error",
  confidence: "confirmed",
  explanation:
    "Running application instances keep querying the old table name until they are redeployed.",
  impact: "Errors for every query against the old name during and after the deploy.",
  remediation:
    "Create the new table (or a view with the new name), migrate callers, then remove the old name later.",
  check(ctx) {
    for (const { stmt, ast, action } of alterActions(ctx)) {
      if (action.type === "rename_table" && isExisting(ctx, ast.table, stmt.ast.line)) {
        ctx.report(stmt, { message: `Renaming table "${ast.table}" to "${action.to}".` });
      }
    }
    for (const { stmt, ast } of statementsOf(ctx, "rename_table")) {
      for (const r of ast.renames) {
        if (isExisting(ctx, r.from, stmt.ast.line))
          ctx.report(stmt, { message: `Renaming table "${r.from}" to "${r.to}".` });
      }
    }
  },
};

/** Widening changes PostgreSQL performs without rewriting the table. */
function isSafeTypeChange(before: string | undefined, after: string): boolean {
  if (!before) return false;
  const b = before.toUpperCase().replace(/\s+/g, "");
  const a = after.toUpperCase().replace(/\s+/g, "");
  const len = (s: string) => Number(/\((\d+)\)/.exec(s)?.[1] ?? NaN);
  const base = (s: string) => s.replace(/\(.*\)/, "");
  const varchar = ["VARCHAR", "CHARACTERVARYING"];
  if (
    varchar.includes(base(b)) &&
    (a === "TEXT" || (varchar.includes(base(a)) && (Number.isNaN(len(a)) || len(a) >= len(b))))
  )
    return true;
  if (base(b) === "NUMERIC" && base(a) === "NUMERIC" && !a.includes(",") && Number.isNaN(len(a)))
    return true;
  return false;
}

export const alterColumnType: Rule = {
  id: "MG007",
  name: "alter-column-type",
  title: "Changing a column type can rewrite the table and lose data",
  severity: "error",
  confidence: "heuristic",
  explanation:
    "Most type changes rewrite every row while holding an ACCESS EXCLUSIVE (PostgreSQL) or metadata (MySQL) lock. Narrowing conversions can truncate values or fail midway.",
  impact:
    "Reads and writes blocked for the duration of the rewrite; possible truncation or cast failures.",
  remediation:
    "Add a new column with the desired type, backfill in batches, switch the application over, then drop the old column. Widening varchar → text is safe in PostgreSQL.",
  check(ctx) {
    for (const { stmt, ast, action } of alterActions(ctx)) {
      if (!isExisting(ctx, ast.table, stmt.ast.line)) continue;
      if (action.type === "alter_column_type") {
        const before = ctx.schemaBefore.table(ast.table)?.columns.get(action.column)?.dataType;
        if (ctx.dialect === "postgres" && isSafeTypeChange(before, action.dataType)) continue;
        ctx.report(stmt, {
          message: `Changing type of "${ast.table}.${action.column}"${before ? ` from ${before}` : ""} to ${action.dataType}.`,
        });
      } else if (action.type === "modify_column" || action.type === "change_column") {
        const name = action.type === "change_column" ? action.from : action.column.name;
        const before = ctx.schemaBefore.table(ast.table)?.columns.get(name)?.dataType;
        if (before && before === action.column.dataType) continue;
        ctx.report(stmt, {
          message: `Redefining column "${ast.table}.${name}"${before ? ` (${before} → ${action.column.dataType})` : ""}.`,
        });
      }
    }
  },
};

export const addNotNullWithoutDefault: Rule = {
  id: "MG008",
  name: "add-required-column-without-default",
  title: "Adding a NOT NULL column without a default fails on non-empty tables",
  severity: "error",
  confidence: "confirmed",
  explanation:
    "Existing rows have no value for the new column, so the database rejects the statement (PostgreSQL, SQLite) or silently fills in a zero value (MySQL non-strict mode).",
  impact:
    "The migration fails in production even though it passed on an empty development database.",
  remediation:
    "Add the column as nullable, backfill it, then add the NOT NULL constraint — or provide a constant DEFAULT.",
  check(ctx) {
    for (const { stmt, ast, action } of alterActions(ctx)) {
      if (action.type !== "add_column") continue;
      const col = action.column;
      if (!col.notNull || col.hasDefault || col.generated) continue;
      if (!isExisting(ctx, ast.table, stmt.ast.line)) continue;
      ctx.report(stmt, {
        message: `Column "${ast.table}.${col.name}" is NOT NULL with no DEFAULT.`,
      });
    }
  },
};

export const setNotNull: Rule = {
  id: "MG009",
  name: "set-not-null",
  title: "SET NOT NULL scans the whole table under an exclusive lock",
  severity: "warning",
  confidence: "heuristic",
  dialects: ["postgres"],
  explanation:
    "PostgreSQL verifies every row while holding an ACCESS EXCLUSIVE lock. Since PostgreSQL 12 the scan is skipped if a validated CHECK (col IS NOT NULL) constraint exists.",
  impact:
    "All reads and writes on the table wait for the scan; the statement fails if any NULL exists.",
  remediation:
    "Add `CHECK (col IS NOT NULL) NOT VALID`, run `VALIDATE CONSTRAINT` in a separate statement, then SET NOT NULL and drop the check.",
  check(ctx) {
    const validated = new Set<string>();
    for (const { action } of alterActions(ctx))
      if (action.type === "validate_constraint") validated.add(action.name);
    for (const { stmt, ast, action } of alterActions(ctx)) {
      if (action.type !== "set_not_null" || !isExisting(ctx, ast.table, stmt.ast.line)) continue;
      if (ctx.isSmallTable(ast.table)) continue;
      if (validated.size > 0) continue; // follows the recommended pattern
      ctx.report(stmt, {
        message: `SET NOT NULL on "${ast.table}.${action.column}" requires a full table scan.`,
      });
    }
  },
};

export const createIndexNonConcurrently: Rule = {
  id: "MG010",
  name: "create-index-non-concurrently",
  title: "Creating an index without CONCURRENTLY blocks writes",
  severity: "warning",
  confidence: "heuristic",
  dialects: ["postgres"],
  explanation:
    "CREATE INDEX holds a SHARE lock that blocks INSERT, UPDATE and DELETE until the index is built.",
  impact: "Writes stall for the whole build, which can take minutes on large tables.",
  remediation:
    "Use CREATE INDEX CONCURRENTLY in its own migration that does not run inside a transaction (most migration tools have a per-migration setting for this).",
  check(ctx) {
    for (const { stmt, ast } of statementsOf(ctx, "create_index")) {
      if (
        ast.concurrently ||
        !isExisting(ctx, ast.table, stmt.ast.line) ||
        ctx.isSmallTable(ast.table)
      )
        continue;
      ctx.report(stmt, {
        message: `Index ${ast.name ? `"${ast.name}" ` : ""}on "${ast.table}" is built without CONCURRENTLY.`,
      });
    }
  },
};

export const dropIndexNonConcurrently: Rule = {
  id: "MG011",
  name: "drop-index-non-concurrently",
  title: "Dropping an index without CONCURRENTLY takes an exclusive lock",
  severity: "warning",
  confidence: "heuristic",
  dialects: ["postgres"],
  explanation:
    "DROP INDEX takes an ACCESS EXCLUSIVE lock on the parent table, queuing every query behind it.",
  impact:
    "Short but complete outage of the table if a long-running query holds a conflicting lock.",
  remediation: "Use DROP INDEX CONCURRENTLY outside a transaction.",
  check(ctx) {
    for (const { stmt, ast } of statementsOf(ctx, "drop_index")) {
      if (ast.concurrently) continue;
      const tables = ast.names
        .map((n) => ctx.schemaBefore.indexNames.get(n))
        .filter((t): t is string => !!t);
      if (
        tables.length > 0 &&
        tables.every((t) => !isExisting(ctx, t, stmt.ast.line) || ctx.isSmallTable(t))
      )
        continue;
      ctx.report(stmt, {
        message: `Dropping index ${ast.names.map((n) => `"${n}"`).join(", ")} without CONCURRENTLY.`,
      });
    }
  },
};

export const expensiveAlteration: Rule = {
  id: "MG012",
  name: "table-rewrite",
  title: "Potentially expensive table alteration",
  severity: "warning",
  confidence: "heuristic",
  explanation:
    "Some ALTER TABLE forms copy the entire table: adding a column whose default is volatile (random(), gen_random_uuid(), serial) in PostgreSQL, or most ALTERs in MySQL unless ALGORITHM=INSTANT/INPLACE applies.",
  impact: "Long exclusive locks and doubled disk usage while the copy runs.",
  remediation:
    "PostgreSQL: add the column without a default, set the default afterwards, then backfill in batches. MySQL: request ALGORITHM=INSTANT or INPLACE, LOCK=NONE so the server refuses instead of silently copying, or use an online schema change tool (gh-ost, pt-online-schema-change).",
  check(ctx) {
    for (const { stmt, ast } of statementsOf(ctx, "alter_table")) {
      if (!isExisting(ctx, ast.table, ast.line) || ctx.isSmallTable(ast.table)) continue;
      if (ctx.dialect === "postgres") {
        for (const a of ast.actions) {
          if (a.type === "add_column" && a.column.volatileDefault) {
            ctx.report(stmt, {
              message: `Adding "${ast.table}.${a.column.name}" with a volatile default rewrites the whole table.`,
            });
          }
        }
      } else if (ctx.dialect === "mysql") {
        const cheap = ast.actions.every(
          (a) =>
            a.type === "rename_table" ||
            a.type === "drop_index" ||
            a.type === "set_default" ||
            a.type === "drop_default",
        );
        if (cheap) continue;
        if (ast.algorithm === "INSTANT" || ast.algorithm === "INPLACE") continue;
        ctx.report(stmt, {
          message: `ALTER TABLE "${ast.table}" does not specify ALGORITHM=INSTANT/INPLACE and may copy the table.`,
        });
      }
    }
  },
};

export const foreignKeyValidation: Rule = {
  id: "MG013",
  name: "foreign-key-validation-lock",
  title: "Adding a foreign key validates every row under lock",
  severity: "warning",
  confidence: "heuristic",
  dialects: ["postgres"],
  explanation:
    "ADD CONSTRAINT ... FOREIGN KEY scans the table and takes SHARE ROW EXCLUSIVE locks on both tables until validation finishes.",
  impact: "Writes to both tables block for the duration of the scan.",
  remediation:
    "Add the constraint with NOT VALID, then run ALTER TABLE ... VALIDATE CONSTRAINT in a separate migration.",
  check(ctx) {
    for (const { stmt, ast, action } of alterActions(ctx)) {
      if (!isExisting(ctx, ast.table, stmt.ast.line) || ctx.isSmallTable(ast.table)) continue;
      const fk =
        action.type === "add_constraint" &&
        action.constraint.type === "foreign_key" &&
        !action.constraint.notValid
          ? action.constraint.columns.join(", ")
          : action.type === "add_column" && action.column.references
            ? action.column.name
            : undefined;
      if (fk)
        ctx.report(stmt, {
          message: `Foreign key on "${ast.table}" (${fk}) is validated immediately.`,
        });
    }
  },
};

export const constraintValidation: Rule = {
  id: "MG014",
  name: "constraint-validation-lock",
  title: "Adding a UNIQUE or CHECK constraint scans the table under lock",
  severity: "warning",
  confidence: "heuristic",
  dialects: ["postgres"],
  explanation:
    "ADD CONSTRAINT UNIQUE builds an index while blocking writes; ADD CONSTRAINT CHECK scans every row under ACCESS EXCLUSIVE lock.",
  impact: "Writes (and for CHECK, reads) block while the constraint is built or validated.",
  remediation:
    "UNIQUE: CREATE UNIQUE INDEX CONCURRENTLY, then ADD CONSTRAINT ... UNIQUE USING INDEX. CHECK: add it NOT VALID and VALIDATE CONSTRAINT separately.",
  check(ctx) {
    for (const { stmt, ast, action } of alterActions(ctx)) {
      if (
        action.type !== "add_constraint" ||
        !isExisting(ctx, ast.table, stmt.ast.line) ||
        ctx.isSmallTable(ast.table)
      )
        continue;
      const c = action.constraint;
      if (
        (c.type === "unique" && !c.usingIndex) ||
        (c.type === "check" && !c.notValid) ||
        c.type === "exclude"
      ) {
        ctx.report(stmt, {
          message: `${c.type.toUpperCase()} constraint${c.name ? ` "${c.name}"` : ""} on "${ast.table}" is built under lock.`,
        });
      }
    }
  },
};

export const dropSchema: Rule = {
  id: "MG015",
  name: "drop-schema",
  title: "Dropping a schema or database",
  severity: "critical",
  confidence: "confirmed",
  explanation: "DROP SCHEMA / DROP DATABASE removes every object inside it.",
  impact: "Catastrophic, irreversible data loss.",
  remediation:
    "Never do this in an application migration. Perform it manually with a verified backup and change approval.",
  check(ctx) {
    for (const { stmt, ast } of statementsOf(ctx, "drop_schema")) {
      ctx.report(stmt, { message: `DROP ${ast.objectType} "${ast.name}".` });
    }
  },
};

export const cascade: Rule = {
  id: "MG016",
  name: "cascade",
  title: "CASCADE silently drops dependent objects",
  severity: "error",
  confidence: "confirmed",
  explanation:
    "CASCADE also drops views, foreign keys and other objects that depend on the target, without listing them.",
  impact: "Unexpected loss of views, constraints or data in other tables.",
  remediation:
    "Drop dependent objects explicitly so the migration documents exactly what is removed.",
  check(ctx) {
    for (const stmt of ctx.migration.statements) {
      const a = stmt.ast;
      const usesCascade =
        ((a.kind === "drop_table" ||
          a.kind === "truncate" ||
          a.kind === "drop_other" ||
          a.kind === "drop_schema") &&
          a.cascade) ||
        (a.kind === "alter_table" &&
          a.actions.some(
            (x) => (x.type === "drop_column" || x.type === "drop_constraint") && x.cascade,
          ));
      if (usesCascade) ctx.report(stmt, { message: "Statement uses CASCADE." });
    }
  },
};

export const mixedSchemaAndData: Rule = {
  id: "MG017",
  name: "mixed-schema-and-data",
  title: "Schema changes and data backfills in the same migration",
  severity: "warning",
  confidence: "heuristic",
  explanation:
    "Combining DDL with large UPDATE/DELETE statements holds DDL locks for as long as the data change runs and makes the migration hard to retry.",
  impact: "Longer lock duration; partial failure is harder to recover from.",
  remediation: "Move backfills into their own migration or a batched background job.",
  check(ctx) {
    const ddl = ctx.migration.statements.filter(
      (s) => s.ast.kind === "alter_table" && isExisting(ctx, s.ast.table, s.ast.line),
    );
    const dml = ctx.migration.statements.filter(
      (s) =>
        (s.ast.kind === "update" || s.ast.kind === "delete") &&
        isExisting(ctx, s.ast.table, s.ast.line),
    );
    if (ddl.length > 0 && dml.length > 0) {
      ctx.report(dml[0], {
        message: `Migration alters tables and also modifies existing rows (${dml.length} statement(s)).`,
      });
    }
  },
};

export const concurrentInTransaction: Rule = {
  id: "MG018",
  name: "concurrently-in-transaction",
  title: "CONCURRENTLY cannot run inside a transaction block",
  severity: "error",
  confidence: "confirmed",
  dialects: ["postgres"],
  explanation:
    "PostgreSQL rejects CREATE/DROP INDEX CONCURRENTLY inside BEGIN ... COMMIT. Many migration tools wrap each file in a transaction by default.",
  impact: "The migration fails at deploy time.",
  remediation:
    "Remove the explicit transaction and disable the tool's automatic transaction for this migration.",
  check(ctx) {
    if (!hasExplicitTransaction(ctx)) return;
    for (const stmt of ctx.migration.statements) {
      const a = stmt.ast;
      if ((a.kind === "create_index" || a.kind === "drop_index") && a.concurrently) {
        ctx.report(stmt, {
          message: "CONCURRENTLY used in a migration with an explicit transaction.",
        });
      }
    }
  },
};

export const unknownReference: Rule = {
  id: "MG019",
  name: "unknown-reference",
  title: "Migration references a table or column that does not exist yet",
  severity: "error",
  confidence: "heuristic",
  explanation:
    "Based on the migrations analysed (and the live schema when connected), the referenced object does not exist at this point. This usually means migrations are ordered incorrectly.",
  impact: "The migration fails when applied in order on a fresh database.",
  remediation:
    "Reorder the migrations or create the referenced object first. If the object is created outside migrations, set `assumeExistingTables` in the config.",
  check(ctx) {
    const schema = ctx.schemaBefore;
    // Only trustworthy when we know the full schema (replayed from the first migration or read from a database).
    if (schema.source === "empty") return;
    const createdHere = new Set<string>();
    for (const stmt of ctx.migration.statements) {
      const a = stmt.ast;
      if (a.kind === "create_table") createdHere.add(a.table);
      const known = (t: string) => schema.hasTable(t) || createdHere.has(t);
      if (a.kind === "create_table") {
        for (const c of a.constraints) {
          if (c.references && !known(c.references.table) && c.references.table !== a.table) {
            ctx.report(stmt, {
              message: `"${a.table}" references unknown table "${c.references.table}".`,
            });
          }
        }
      }
      if (a.kind === "alter_table") {
        if (!known(a.table) && !a.ifExists) {
          ctx.report(stmt, { message: `ALTER TABLE on unknown table "${a.table}".` });
          continue;
        }
        if (!schema.hasTable(a.table)) continue;
        for (const x of a.actions) {
          const col =
            x.type === "drop_column" && !x.ifExists
              ? x.column
              : x.type === "rename_column"
                ? x.from
                : x.type === "alter_column_type" || x.type === "set_not_null"
                  ? x.column
                  : undefined;
          if (col && !schema.hasColumn(a.table, col)) {
            ctx.report(stmt, {
              message: `Column "${a.table}.${col}" does not exist at this point.`,
            });
          }
          if (
            x.type === "add_constraint" &&
            x.constraint.references &&
            !known(x.constraint.references.table)
          ) {
            ctx.report(stmt, {
              message: `Foreign key references unknown table "${x.constraint.references.table}".`,
            });
          }
        }
      }
      if (a.kind === "create_index" && !known(a.table)) {
        ctx.report(stmt, { message: `Index on unknown table "${a.table}".` });
      }
    }
  },
};

export const missingForeignKeyIndex: Rule = {
  id: "MG021",
  name: "missing-foreign-key-index",
  title: "Foreign key column without an index",
  severity: "warning",
  confidence: "heuristic",
  explanation:
    "PostgreSQL and SQLite do not index foreign key columns automatically. Joins on the column and deletes from the parent table (which must check for referencing rows) become sequential scans. MySQL InnoDB creates the index automatically.",
  impact: "Slow joins and slow, lock-heavy deletes on the referenced table as data grows.",
  remediation:
    "Create an index whose leading columns are the foreign key columns (CONCURRENTLY on PostgreSQL).",
  dialects: ["postgres", "sqlite"],
  check(ctx) {
    // Foreign keys are often indexed later in the same file, so judge against the schema after it.
    const after = ctx.schemaBefore.clone();
    for (const s of ctx.migration.statements) after.apply(s.ast, ctx.migration.file.path);
    for (const stmt of ctx.migration.statements) {
      const a = stmt.ast;
      const added: Array<{ table: string; columns: string[] }> = [];
      if (a.kind === "create_table") {
        for (const c of a.constraints)
          if (c.type === "foreign_key" && c.columns.length)
            added.push({ table: a.table, columns: c.columns });
      } else if (a.kind === "alter_table") {
        for (const x of a.actions) {
          if (x.type === "add_constraint" && x.constraint.type === "foreign_key")
            added.push({ table: a.table, columns: x.constraint.columns });
          if (x.type === "add_column" && x.column.references)
            added.push({ table: a.table, columns: [x.column.name] });
        }
      }
      for (const fk of added) {
        if (!after.hasTable(fk.table) || after.hasCoveringIndex(fk.table, fk.columns)) continue;
        ctx.report(stmt, {
          message: `Missing index on foreign key "${fk.table}" (${fk.columns.join(", ")}).`,
          remediation: `CREATE INDEX${ctx.dialect === "postgres" ? " CONCURRENTLY" : ""} ${fk.table.replace(/\W/g, "_")}_${fk.columns.join("_")}_idx ON ${fk.table} (${fk.columns.join(", ")});`,
        });
      }
    }
  },
};

export const syntaxError: Rule = {
  id: "MG023",
  name: "syntax-error",
  title: "SQL could not be tokenised",
  severity: "error",
  confidence: "confirmed",
  explanation:
    "The file contains an unterminated string, comment, quoted identifier or unbalanced parentheses.",
  impact:
    "The migration will fail to run, and MigrateGuard cannot analyse statements after the error.",
  remediation: "Fix the syntax error reported at the given line.",
  check(ctx) {
    for (const e of ctx.migration.syntaxErrors) {
      ctx.report(undefined, { message: `${e.message} (column ${e.column}).`, line: e.line });
    }
  },
};

export const unparsedStatement: Rule = {
  id: "MG022",
  name: "unanalyzed-statement",
  title: "Statement not analysed",
  severity: "info",
  confidence: "heuristic",
  explanation:
    "MigrateGuard does not model this kind of statement, so it cannot assess its risk. This is common for functions, triggers and vendor-specific commands.",
  impact: "Unknown — review manually.",
  remediation:
    "Review the statement by hand. Write a custom rule if this pattern recurs in your codebase.",
  check(ctx) {
    for (const stmt of ctx.migration.statements) {
      if (stmt.ast.kind === "unknown") {
        ctx.report(stmt, {
          message: `Statement starting with "${stmt.ast.keyword}" was not analysed.`,
        });
      }
      if (stmt.ast.kind === "alter_table") {
        for (const a of stmt.ast.actions) {
          if (a.type === "other")
            ctx.report(stmt, {
              message: `ALTER TABLE action not analysed: ${a.text.slice(0, 60)}`,
            });
        }
      }
    }
  },
};

export const dialectCompatibility: Rule = {
  id: "MG024",
  name: "dialect-compatibility",
  title: "Statement is not supported by the target database",
  severity: "error",
  confidence: "confirmed",
  explanation: "The statement uses syntax the configured database engine does not support.",
  impact: "The migration fails at deploy time.",
  remediation:
    "Rewrite the statement for the target engine (see the message for the specific construct).",
  check(ctx) {
    for (const stmt of ctx.migration.statements) {
      const a = stmt.ast;
      const report = (message: string) => ctx.report(stmt, { message });
      if (ctx.dialect !== "postgres") {
        if ((a.kind === "create_index" || a.kind === "drop_index") && a.concurrently)
          report("CONCURRENTLY is PostgreSQL-only.");
        if (a.kind === "alter_type") report("ALTER TYPE is PostgreSQL-only.");
      }
      if (ctx.dialect !== "mysql" && a.kind === "alter_table") {
        for (const x of a.actions) {
          if (x.type === "modify_column" || x.type === "change_column") {
            report(
              `ALTER TABLE ... ${x.type === "modify_column" ? "MODIFY" : "CHANGE"} is MySQL-only.`,
            );
          }
        }
      }
      if (ctx.dialect === "mysql" && a.kind === "alter_table") {
        for (const x of a.actions) {
          if (x.type === "set_not_null" || x.type === "drop_not_null")
            report("ALTER COLUMN SET/DROP NOT NULL is not MySQL syntax; use MODIFY COLUMN.");
          if (x.type === "alter_column_type")
            report("ALTER COLUMN ... TYPE is not MySQL syntax; use MODIFY COLUMN.");
          if (x.type === "add_constraint" && x.constraint.notValid)
            report("NOT VALID is PostgreSQL-only.");
        }
      }
      if (ctx.dialect === "sqlite" && a.kind === "alter_table") {
        const supported = new Set(["add_column", "drop_column", "rename_column", "rename_table"]);
        for (const x of a.actions) {
          if (!supported.has(x.type) && x.type !== "other") {
            report(
              `SQLite ALTER TABLE does not support ${x.type.replace(/_/g, " ")}; recreate the table instead.`,
            );
          }
        }
        if (a.actions.length > 1)
          report("SQLite ALTER TABLE accepts a single action per statement.");
        if (
          ctx.serverVersion !== undefined &&
          ctx.serverVersion < 3035 &&
          a.actions.some((x) => x.type === "drop_column")
        ) {
          report("DROP COLUMN requires SQLite 3.35 or newer.");
        }
      }
    }
  },
};

export const missingLockTimeout: Rule = {
  id: "MG025",
  name: "missing-lock-timeout",
  title: "Locking DDL without a lock_timeout",
  severity: "info",
  confidence: "heuristic",
  dialects: ["postgres"],
  explanation:
    "An ALTER TABLE that waits for a lock blocks every query queued behind it. Without lock_timeout a single long-running transaction can turn a fast migration into an outage.",
  impact: "Cascading query pile-up while the migration waits for its lock.",
  remediation: "Start the migration with `SET lock_timeout = '5s';` (and retry on failure).",
  check(ctx) {
    if (ctx.migration.statements.some((s) => s.ast.kind === "set" && s.ast.name === "lock_timeout"))
      return;
    const first = ctx.migration.statements.find(
      (s) =>
        s.ast.kind === "alter_table" &&
        isExisting(ctx, s.ast.table, s.ast.line) &&
        !ctx.isSmallTable(s.ast.table),
    );
    if (first)
      ctx.report(first, {
        message: "Migration alters an existing table without setting lock_timeout.",
      });
  },
};

export const builtinRules: Rule[] = [
  dropColumn,
  dropTable,
  truncate,
  unboundedDml,
  renameColumn,
  renameTable,
  alterColumnType,
  addNotNullWithoutDefault,
  setNotNull,
  createIndexNonConcurrently,
  dropIndexNonConcurrently,
  expensiveAlteration,
  foreignKeyValidation,
  constraintValidation,
  dropSchema,
  cascade,
  mixedSchemaAndData,
  concurrentInTransaction,
  unknownReference,
  missingForeignKeyIndex,
  unparsedStatement,
  syntaxError,
  dialectCompatibility,
  missingLockTimeout,
];

/** Cross-file rules implemented in the analyzer, listed here for documentation and config. */
export const crossFileRules = [
  {
    id: "MG020",
    name: "migration-ordering",
    title: "Migration ordering problem",
    severity: "warning" as const,
    confidence: "confirmed" as const,
    explanation:
      "Two migrations share a version, or a pending migration sorts before one that has already been applied to the database.",
    impact:
      "Tools may skip or run migrations in an unexpected order, leaving environments inconsistent.",
    remediation:
      "Give each migration a unique, increasing version (timestamps avoid collisions between branches).",
  },
  {
    id: "MG026",
    name: "history-drift",
    title: "Applied migration missing from disk",
    severity: "warning" as const,
    confidence: "confirmed" as const,
    explanation:
      "The database history lists a migration that no longer exists in the migrations directory.",
    impact:
      "Environments may diverge; the schema model built from files will not match the database.",
    remediation: "Restore the missing file, or confirm it was intentionally squashed.",
  },
];
