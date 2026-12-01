import type { Dialect } from "../core/types.js";
import type { AlterAction, ColumnDef, ForeignKeyRef, Statement, TableConstraint } from "./ast.js";
import type { Token } from "./lexer.js";
import type { RawStatement } from "./splitter.js";

/** Functions whose results differ per row; a DEFAULT using them forces a table rewrite. */
const VOLATILE_FUNCTIONS = new Set([
  "RANDOM",
  "GEN_RANDOM_UUID",
  "UUID_GENERATE_V1",
  "UUID_GENERATE_V1MC",
  "UUID_GENERATE_V4",
  "CLOCK_TIMESTAMP",
  "TIMEOFDAY",
  "NEXTVAL",
  "UUID",
  "RAND",
]);

const SERIAL_TYPES = new Set([
  "SERIAL",
  "BIGSERIAL",
  "SMALLSERIAL",
  "SERIAL4",
  "SERIAL8",
  "SERIAL2",
]);

/** Keywords that end a column's data type and start its constraints. */
const COLUMN_CONSTRAINT_START = new Set([
  "CONSTRAINT",
  "NOT",
  "NULL",
  "DEFAULT",
  "PRIMARY",
  "UNIQUE",
  "REFERENCES",
  "CHECK",
  "COLLATE",
  "GENERATED",
  "AUTO_INCREMENT",
  "AUTOINCREMENT",
  "COMMENT",
  "IDENTITY",
  "ON",
  "FIRST",
  "AFTER",
  "AS",
  "INVISIBLE",
  "VISIBLE",
]);

class Cursor {
  pos = 0;
  constructor(
    readonly tokens: Token[],
    readonly dialect: Dialect,
  ) {}

  get done(): boolean {
    return this.pos >= this.tokens.length;
  }

  peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  next(): Token | undefined {
    return this.tokens[this.pos++];
  }

  isWord(...values: string[]): boolean {
    const t = this.peek();
    return t?.type === "word" && values.includes(t.value);
  }

  isPunct(value: string): boolean {
    const t = this.peek();
    return t?.type === "punct" && t.value === value;
  }

  accept(...values: string[]): boolean {
    if (this.isWord(...values)) {
      this.pos++;
      return true;
    }
    return false;
  }

  /** Accepts a sequence of words, e.g. acceptSeq("IF", "NOT", "EXISTS"). */
  acceptSeq(...values: string[]): boolean {
    for (let k = 0; k < values.length; k++) {
      const t = this.peek(k);
      if (t?.type !== "word" || t.value !== values[k]) return false;
    }
    this.pos += values.length;
    return true;
  }

  acceptPunct(value: string): boolean {
    if (this.isPunct(value)) {
      this.pos++;
      return true;
    }
    return false;
  }

  /** Reads an identifier (quoted or bare) and normalises it to lower case for comparison. */
  ident(): string | undefined {
    const t = this.peek();
    if (!t || (t.type !== "word" && t.type !== "quoted" && t.type !== "string")) return undefined;
    this.pos++;
    return t.type === "word" ? t.raw.toLowerCase() : t.value.toLowerCase();
  }

  /**
   * Reads `a`, `s.a` or `db.s.a`, dropping default schemas so `public.users` and `users`
   * refer to the same table.
   */
  qualifiedName(): string | undefined {
    const parts: string[] = [];
    const first = this.ident();
    if (first === undefined) return undefined;
    parts.push(first);
    while (this.isPunct(".")) {
      this.pos++;
      const p = this.ident();
      if (p === undefined) break;
      parts.push(p);
    }
    if (parts.length > 1 && ["public", "main", "dbo"].includes(parts[0]!)) parts.shift();
    return parts.join(".");
  }

  /** Consumes a balanced parenthesised group and returns the tokens inside it. */
  group(): Token[] {
    if (!this.acceptPunct("(")) return [];
    const inner: Token[] = [];
    let depth = 1;
    while (!this.done) {
      const t = this.next()!;
      if (t.type === "punct" && t.value === "(") depth++;
      if (t.type === "punct" && t.value === ")") {
        depth--;
        if (depth === 0) break;
      }
      inner.push(t);
    }
    return inner;
  }

  /** Like `group()`, but returns the parenthesised tokens including both parentheses. */
  groupWithParens(): Token[] {
    const start = this.pos;
    this.group();
    return this.tokens.slice(start, this.pos);
  }

  /** Consumes tokens until a top-level comma or the end, returning them. */
  untilComma(): Token[] {
    const out: Token[] = [];
    let depth = 0;
    while (!this.done) {
      const t = this.peek()!;
      if (t.type === "punct" && t.value === "," && depth === 0) break;
      if (t.type === "punct" && t.value === "(") depth++;
      if (t.type === "punct" && t.value === ")") depth--;
      out.push(t);
      this.pos++;
    }
    return out;
  }

  rest(): Token[] {
    const r = this.tokens.slice(this.pos);
    this.pos = this.tokens.length;
    return r;
  }
}

const text = (tokens: Token[]): string => tokens.map((t) => t.raw).join(" ");

/** Canonical spelling for a data type: `numeric ( 10 , 2 )` → `NUMERIC(10,2)`. */
const typeText = (tokens: Token[]): string =>
  text(tokens)
    .replace(/\s*([(),])\s*/g, "$1")
    .toUpperCase();

/** Splits tokens at top-level commas. */
function splitCommas(tokens: Token[]): Token[][] {
  const parts: Token[][] = [];
  let cur: Token[] = [];
  let depth = 0;
  for (const t of tokens) {
    if (t.type === "punct" && t.value === "(") depth++;
    if (t.type === "punct" && t.value === ")") depth--;
    if (t.type === "punct" && t.value === "," && depth === 0) {
      parts.push(cur);
      cur = [];
      continue;
    }
    cur.push(t);
  }
  if (cur.length) parts.push(cur);
  return parts;
}

function identList(tokens: Token[]): string[] {
  return splitCommas(tokens)
    .map((part) => {
      const t = part[0];
      if (!t) return "";
      return t.type === "word" ? t.raw.toLowerCase() : t.value.toLowerCase();
    })
    .filter(Boolean);
}

function isVolatile(tokens: Token[]): boolean {
  return tokens.some(
    (t, i) => t.type === "word" && VOLATILE_FUNCTIONS.has(t.value) && tokens[i + 1]?.value === "(",
  );
}

function parseReferences(c: Cursor): ForeignKeyRef | undefined {
  if (!c.accept("REFERENCES")) return undefined;
  const table = c.qualifiedName() ?? "";
  const columns = c.isPunct("(") ? identList(c.group()) : [];
  return { table, columns };
}

/** Parses a column definition: `name type [constraints...]`. */
function parseColumn(tokens: Token[], dialect: Dialect): ColumnDef | undefined {
  const c = new Cursor(tokens, dialect);
  const name = c.ident();
  if (!name) return undefined;
  const typeTokens: Token[] = [];
  while (!c.done && !c.isWord(...COLUMN_CONSTRAINT_START)) {
    const t = c.peek()!;
    if (t.type === "punct" && t.value === "(") {
      typeTokens.push(...c.groupWithParens());
      continue;
    }
    typeTokens.push(t);
    c.pos++;
  }
  const dataType = typeText(typeTokens);
  const col: ColumnDef = {
    name,
    dataType,
    notNull: false,
    primaryKey: false,
    unique: false,
    hasDefault: false,
    volatileDefault: SERIAL_TYPES.has(typeTokens[0]?.value ?? ""),
    generated: false,
  };
  if (SERIAL_TYPES.has(typeTokens[0]?.value ?? "")) {
    col.hasDefault = true;
    col.notNull = true;
  }

  while (!c.done) {
    if (c.accept("CONSTRAINT")) {
      c.ident();
      continue;
    }
    if (c.acceptSeq("NOT", "NULL")) {
      col.notNull = true;
      continue;
    }
    if (c.accept("NULL")) continue;
    if (c.acceptSeq("PRIMARY", "KEY")) {
      col.primaryKey = true;
      col.notNull = true;
      continue;
    }
    if (c.accept("UNIQUE")) {
      c.accept("KEY");
      col.unique = true;
      continue;
    }
    if (c.accept("DEFAULT")) {
      const expr: Token[] = [];
      if (c.isPunct("(")) {
        expr.push(...c.groupWithParens());
      } else {
        // A default is one expression: literal, function call, or cast chain.
        while (!c.done && !(c.isWord(...COLUMN_CONSTRAINT_START) && !c.isWord("NULL"))) {
          const t = c.peek()!;
          if (t.type === "punct" && t.value === "(") {
            expr.push(...c.groupWithParens());
            continue;
          }
          expr.push(t);
          c.pos++;
        }
      }
      col.hasDefault = true;
      col.defaultExpr = text(expr);
      col.volatileDefault = col.volatileDefault || isVolatile(expr);
      continue;
    }
    if (c.isWord("REFERENCES")) {
      col.references = parseReferences(c);
      // ON DELETE / ON UPDATE / MATCH / DEFERRABLE clauses
      while (c.isWord("ON", "MATCH", "DEFERRABLE", "INITIALLY", "NOT")) {
        if (c.isWord("NOT") && c.peek(1)?.value !== "DEFERRABLE") break;
        c.pos++;
        c.next();
        if (c.isWord("NULL", "DEFAULT", "ACTION")) c.pos++;
      }
      continue;
    }
    if (c.accept("CHECK")) {
      c.group();
      continue;
    }
    if (c.accept("GENERATED")) {
      col.generated = true;
      col.hasDefault = true;
      // GENERATED ALWAYS AS (expr) STORED | GENERATED ... AS IDENTITY
      while (!c.done && !c.isPunct("(") && !c.isWord("NOT", "PRIMARY", "UNIQUE", "REFERENCES"))
        c.pos++;
      if (c.isPunct("(")) c.group();
      c.accept("STORED", "VIRTUAL");
      continue;
    }
    if (c.accept("AS")) {
      // MySQL/SQLite generated column: AS (expr) [STORED|VIRTUAL]
      col.generated = true;
      col.hasDefault = true;
      c.group();
      c.accept("STORED", "VIRTUAL");
      continue;
    }
    if (c.accept("AUTO_INCREMENT", "AUTOINCREMENT", "IDENTITY")) {
      col.hasDefault = true;
      if (c.isPunct("(")) c.group();
      continue;
    }
    // COLLATE x, COMMENT 'x', ON UPDATE ..., FIRST, AFTER col, anything else
    c.pos++;
  }
  return col;
}

function parseTableConstraint(tokens: Token[], dialect: Dialect): TableConstraint | undefined {
  const c = new Cursor(tokens, dialect);
  let name: string | undefined;
  if (c.accept("CONSTRAINT")) name = c.ident();
  const base = { name, notValid: false, usingIndex: false };
  if (c.acceptSeq("PRIMARY", "KEY")) {
    return { ...base, type: "primary_key", columns: identList(c.group()) };
  }
  if (c.acceptSeq("FOREIGN", "KEY")) {
    if (!c.isPunct("(")) c.ident(); // MySQL allows an index name here
    const columns = identList(c.group());
    const references = parseReferences(c);
    const rest = c.rest();
    return {
      ...base,
      type: "foreign_key",
      columns,
      references,
      notValid: hasSeq(rest, "NOT", "VALID"),
    };
  }
  if (c.accept("UNIQUE")) {
    c.accept("KEY", "INDEX");
    if (c.acceptSeq("USING", "INDEX")) {
      const idx = c.ident();
      return { ...base, type: "unique", columns: idx ? [] : [], usingIndex: true };
    }
    if (!c.isPunct("(")) c.ident();
    const columns = identList(c.group());
    return { ...base, type: "unique", columns, notValid: hasSeq(c.rest(), "NOT", "VALID") };
  }
  if (c.accept("CHECK")) {
    c.group();
    return { ...base, type: "check", columns: [], notValid: hasSeq(c.rest(), "NOT", "VALID") };
  }
  if (c.accept("EXCLUDE")) return { ...base, type: "exclude", columns: [] };
  if (c.accept("KEY", "INDEX", "FULLTEXT", "SPATIAL")) {
    c.accept("KEY", "INDEX");
    if (!c.isPunct("(")) c.ident();
    return { ...base, type: "index", columns: identList(c.group()) };
  }
  return undefined;
}

function hasSeq(tokens: Token[], ...words: string[]): boolean {
  for (let i = 0; i + words.length <= tokens.length; i++) {
    if (words.every((w, k) => tokens[i + k]?.type === "word" && tokens[i + k]?.value === w))
      return true;
  }
  return false;
}

function hasWord(tokens: Token[], word: string): boolean {
  return tokens.some((t) => t.type === "word" && t.value === word);
}

function parseCreateTable(c: Cursor, temporary: boolean): Statement | undefined {
  const ifNotExists = c.acceptSeq("IF", "NOT", "EXISTS");
  const table = c.qualifiedName();
  if (!table) return undefined;
  if (!c.isPunct("(")) {
    // CREATE TABLE x AS SELECT ... / LIKE other
    return {
      kind: "create_table",
      table,
      ifNotExists,
      temporary,
      columns: [],
      constraints: [],
      asSelect: true,
      line: 0,
      endLine: 0,
    };
  }
  const body = c.group();
  const columns: ColumnDef[] = [];
  const constraints: TableConstraint[] = [];
  for (const part of splitCommas(body)) {
    const first = part[0];
    if (!first) continue;
    const isConstraint =
      first.type === "word" &&
      [
        "CONSTRAINT",
        "PRIMARY",
        "FOREIGN",
        "UNIQUE",
        "CHECK",
        "EXCLUDE",
        "KEY",
        "INDEX",
        "FULLTEXT",
        "SPATIAL",
      ].includes(first.value) &&
      // "key" and "index" can also be column names; as constraints they are followed by "(" or "name (".
      (!["KEY", "INDEX"].includes(first.value) || part[1]?.value === "(" || part[2]?.value === "(");
    if (isConstraint) {
      const con = parseTableConstraint(part, c.dialect);
      if (con) constraints.push(con);
    } else {
      const col = parseColumn(part, c.dialect);
      if (col) columns.push(col);
    }
  }
  for (const col of columns) {
    if (col.references) {
      constraints.push({
        type: "foreign_key",
        columns: [col.name],
        references: col.references,
        notValid: false,
        usingIndex: false,
      });
    }
  }
  return {
    kind: "create_table",
    table,
    ifNotExists,
    temporary,
    columns,
    constraints,
    asSelect: false,
    line: 0,
    endLine: 0,
  };
}

function parseAlterAction(tokens: Token[], dialect: Dialect): AlterAction {
  const c = new Cursor(tokens, dialect);
  const other = (): AlterAction => ({ type: "other", text: text(tokens) });

  if (c.accept("ADD")) {
    if (
      c.isWord(
        "CONSTRAINT",
        "PRIMARY",
        "FOREIGN",
        "UNIQUE",
        "CHECK",
        "EXCLUDE",
        "INDEX",
        "KEY",
        "FULLTEXT",
        "SPATIAL",
      )
    ) {
      const con = parseTableConstraint(c.rest(), dialect);
      return con ? { type: "add_constraint", constraint: con } : other();
    }
    c.accept("COLUMN");
    const ifNotExists = c.acceptSeq("IF", "NOT", "EXISTS");
    const col = parseColumn(c.rest(), dialect);
    return col ? { type: "add_column", column: col, ifNotExists } : other();
  }

  if (c.accept("DROP")) {
    if (c.accept("CONSTRAINT")) {
      const ifExists = c.acceptSeq("IF", "EXISTS");
      const name = c.ident() ?? "";
      return { type: "drop_constraint", name, ifExists, cascade: c.accept("CASCADE") };
    }
    if (c.acceptSeq("FOREIGN", "KEY") || c.acceptSeq("PRIMARY", "KEY") || c.accept("CHECK")) {
      return {
        type: "drop_constraint",
        name: c.ident() ?? "primary",
        ifExists: false,
        cascade: false,
      };
    }
    if (c.accept("INDEX", "KEY")) return { type: "drop_index", name: c.ident() ?? "" };
    c.accept("COLUMN");
    const ifExists = c.acceptSeq("IF", "EXISTS");
    const column = c.ident();
    if (!column) return other();
    const rest = c.rest();
    return { type: "drop_column", column, ifExists, cascade: hasWord(rest, "CASCADE") };
  }

  if (c.accept("ALTER")) {
    c.accept("COLUMN");
    const column = c.ident();
    if (!column) return other();
    if (c.acceptSeq("SET", "DATA", "TYPE") || c.accept("TYPE")) {
      const rest = c.rest();
      const usingIdx = rest.findIndex((t) => t.type === "word" && t.value === "USING");
      const typeTokens = usingIdx === -1 ? rest : rest.slice(0, usingIdx);
      const collateIdx = typeTokens.findIndex((t) => t.type === "word" && t.value === "COLLATE");
      const dataType = typeText(collateIdx === -1 ? typeTokens : typeTokens.slice(0, collateIdx));
      return { type: "alter_column_type", column, dataType, using: usingIdx !== -1 };
    }
    if (c.acceptSeq("SET", "NOT", "NULL")) return { type: "set_not_null", column };
    if (c.acceptSeq("DROP", "NOT", "NULL")) return { type: "drop_not_null", column };
    if (c.acceptSeq("SET", "DEFAULT")) {
      const expr = c.rest();
      return { type: "set_default", column, expr: text(expr), volatile: isVolatile(expr) };
    }
    if (c.acceptSeq("DROP", "DEFAULT")) return { type: "drop_default", column };
    return other();
  }

  if (c.accept("RENAME")) {
    if (c.accept("COLUMN")) {
      const from = c.ident();
      c.accept("TO");
      const to = c.ident();
      return from && to ? { type: "rename_column", from, to } : other();
    }
    if (c.accept("TO", "AS")) {
      const to = c.qualifiedName();
      return to ? { type: "rename_table", to } : other();
    }
    if (c.accept("INDEX", "KEY", "CONSTRAINT")) return other();
    // PostgreSQL: RENAME old TO new (column implied)
    const from = c.ident();
    if (from && c.accept("TO")) {
      const to = c.ident();
      if (to) return { type: "rename_column", from, to };
    }
    return other();
  }

  if (c.accept("MODIFY")) {
    c.accept("COLUMN");
    const col = parseColumn(c.rest(), dialect);
    return col ? { type: "modify_column", column: col } : other();
  }

  if (c.accept("CHANGE")) {
    c.accept("COLUMN");
    const from = c.ident();
    const col = parseColumn(c.rest(), dialect);
    return from && col ? { type: "change_column", from, column: col } : other();
  }

  if (c.acceptSeq("VALIDATE", "CONSTRAINT"))
    return { type: "validate_constraint", name: c.ident() ?? "" };

  return other();
}

function parseAlterTable(c: Cursor): Statement | undefined {
  c.accept("ONLY");
  const ifExists = c.acceptSeq("IF", "EXISTS");
  c.accept("ONLY");
  const table = c.qualifiedName();
  if (!table) return undefined;
  const actions: AlterAction[] = [];
  let algorithm: string | undefined;
  let lock: string | undefined;
  for (const part of splitCommas(c.rest())) {
    // MySQL table options can appear as comma-separated items: ALGORITHM=INPLACE, LOCK=NONE
    const first = part[0];
    if (first?.type === "word" && (first.value === "ALGORITHM" || first.value === "LOCK")) {
      const value = part.find((t, i) => i > 0 && t.type === "word")?.value;
      if (first.value === "ALGORITHM") algorithm = value;
      else lock = value;
      continue;
    }
    if (part.length) actions.push(parseAlterAction(part, c.dialect));
  }
  return { kind: "alter_table", table, ifExists, actions, algorithm, lock, line: 0, endLine: 0 };
}

function parseCreateIndex(c: Cursor, unique: boolean): Statement | undefined {
  const concurrently = c.accept("CONCURRENTLY");
  const ifNotExists = c.acceptSeq("IF", "NOT", "EXISTS");
  let name: string | undefined;
  if (!c.isWord("ON")) name = c.qualifiedName();
  if (!c.accept("ON")) return undefined;
  c.accept("ONLY");
  const table = c.qualifiedName();
  if (!table) return undefined;
  if (c.accept("USING")) c.ident();
  const columns = splitCommas(c.group())
    .map((part) => {
      const t = part[0];
      if (!t) return "";
      // Expression indexes start with "(" or a function call; record them by their raw text.
      if (t.type === "punct" || part[1]?.value === "(") return `(${text(part)})`;
      return t.type === "word" ? t.raw.toLowerCase() : t.value.toLowerCase();
    })
    .filter(Boolean);
  const rest = c.rest();
  return {
    kind: "create_index",
    name,
    table,
    columns,
    unique,
    concurrently,
    ifNotExists,
    partial: hasWord(rest, "WHERE"),
    line: 0,
    endLine: 0,
  };
}

function nameList(c: Cursor): string[] {
  const names: string[] = [];
  do {
    const n = c.qualifiedName();
    if (n) names.push(n);
  } while (c.acceptPunct(","));
  return names;
}

function parseDrop(c: Cursor): Statement | undefined {
  if (c.accept("TABLE")) {
    const ifExists = c.acceptSeq("IF", "EXISTS");
    const tables = nameList(c);
    return {
      kind: "drop_table",
      tables,
      ifExists,
      cascade: hasWord(c.rest(), "CASCADE"),
      line: 0,
      endLine: 0,
    };
  }
  if (c.accept("INDEX")) {
    const concurrently = c.accept("CONCURRENTLY");
    const ifExists = c.acceptSeq("IF", "EXISTS");
    const names = nameList(c);
    let table: string | undefined;
    if (c.accept("ON")) table = c.qualifiedName();
    return { kind: "drop_index", names, table, concurrently, ifExists, line: 0, endLine: 0 };
  }
  if (c.isWord("SCHEMA", "DATABASE")) {
    const objectType = c.next()!.value as "SCHEMA" | "DATABASE";
    c.acceptSeq("IF", "EXISTS");
    const name = c.qualifiedName() ?? "";
    return {
      kind: "drop_schema",
      objectType,
      name,
      cascade: hasWord(c.rest(), "CASCADE"),
      line: 0,
      endLine: 0,
    };
  }
  const objectTokens: string[] = [];
  while (!c.done && c.peek()!.type === "word" && !c.isWord("IF") && objectTokens.length < 3) {
    const v = c.peek()!.value;
    objectTokens.push(v);
    c.pos++;
    if (
      [
        "VIEW",
        "TYPE",
        "FUNCTION",
        "SEQUENCE",
        "TRIGGER",
        "PROCEDURE",
        "EXTENSION",
        "DOMAIN",
        "POLICY",
        "RULE",
        "EVENT",
      ].includes(v)
    )
      break;
  }
  c.acceptSeq("IF", "EXISTS");
  const names = nameList(c);
  return {
    kind: "drop_other",
    objectType: objectTokens.join(" "),
    names,
    cascade: hasWord(c.rest(), "CASCADE"),
    line: 0,
    endLine: 0,
  };
}

function parseStatementTokens(tokens: Token[], dialect: Dialect): Statement {
  const c = new Cursor(tokens, dialect);
  const first = c.peek();
  const unknown = (): Statement => ({
    kind: "unknown",
    keyword: first?.type === "word" ? first.value : (first?.raw ?? ""),
    line: 0,
    endLine: 0,
  });
  if (!first || first.type !== "word") return unknown();

  if (c.accept("CREATE")) {
    c.acceptSeq("OR", "REPLACE");
    const temporary = c.accept("TEMP", "TEMPORARY");
    c.accept("UNLOGGED", "GLOBAL", "LOCAL");
    if (c.accept("TABLE")) return parseCreateTable(c, temporary) ?? unknown();
    const unique = c.accept("UNIQUE");
    c.accept("FULLTEXT", "SPATIAL");
    if (c.accept("INDEX")) return parseCreateIndex(c, unique) ?? unknown();
    const objectType = c.next()?.value ?? "";
    if (objectType === "MATERIALIZED") c.next();
    return { kind: "create_other", objectType, name: c.qualifiedName(), line: 0, endLine: 0 };
  }
  if (c.accept("ALTER")) {
    if (c.accept("TABLE")) return parseAlterTable(c) ?? unknown();
    if (c.accept("TYPE")) {
      const name = c.qualifiedName() ?? "";
      const action = c.acceptSeq("ADD", "VALUE")
        ? "add_value"
        : c.acceptSeq("RENAME", "VALUE")
          ? "rename_value"
          : "other";
      return { kind: "alter_type", name, action, line: 0, endLine: 0 };
    }
    return unknown();
  }
  if (c.accept("DROP")) return parseDrop(c) ?? unknown();
  if (c.accept("TRUNCATE")) {
    c.accept("TABLE");
    c.accept("ONLY");
    const tables = nameList(c);
    return { kind: "truncate", tables, cascade: hasWord(c.rest(), "CASCADE"), line: 0, endLine: 0 };
  }
  if (c.accept("RENAME")) {
    c.accept("TABLE");
    const renames: Array<{ from: string; to: string }> = [];
    do {
      const from = c.qualifiedName();
      c.accept("TO");
      const to = c.qualifiedName();
      if (from && to) renames.push({ from, to });
    } while (c.acceptPunct(","));
    return { kind: "rename_table", renames, line: 0, endLine: 0 };
  }
  if (c.accept("UPDATE")) {
    c.accept("ONLY", "LOW_PRIORITY", "IGNORE");
    const table = c.qualifiedName() ?? "";
    return { kind: "update", table, hasWhere: hasTopLevelWhere(c.rest()), line: 0, endLine: 0 };
  }
  if (c.accept("DELETE")) {
    c.accept("LOW_PRIORITY", "QUICK", "IGNORE");
    c.accept("FROM");
    c.accept("ONLY");
    const table = c.qualifiedName() ?? "";
    return { kind: "delete", table, hasWhere: hasTopLevelWhere(c.rest()), line: 0, endLine: 0 };
  }
  if (c.accept("INSERT", "REPLACE")) {
    c.accept("IGNORE");
    c.accept("INTO");
    return { kind: "insert", table: c.qualifiedName() ?? "", line: 0, endLine: 0 };
  }
  if (
    c.isWord("BEGIN", "START") &&
    (tokens.length <= 3 || c.peek(1)?.value === "TRANSACTION" || c.peek(1)?.value === "WORK")
  ) {
    return { kind: "transaction", op: "begin", line: 0, endLine: 0 };
  }
  if (c.isWord("COMMIT", "END")) return { kind: "transaction", op: "commit", line: 0, endLine: 0 };
  if (c.isWord("ROLLBACK")) return { kind: "transaction", op: "rollback", line: 0, endLine: 0 };
  if (c.accept("SET")) {
    c.accept("LOCAL", "SESSION");
    const name = c.ident() ?? "";
    c.accept("TO");
    if (c.peek()?.value === "=") c.pos++;
    return { kind: "set", name, value: text(c.rest()).replace(/^'|'$/g, ""), line: 0, endLine: 0 };
  }
  if (c.isWord("PRAGMA"))
    return {
      kind: "set",
      name: `pragma:${tokens[1]?.raw.toLowerCase() ?? ""}`,
      value: text(tokens.slice(2)),
      line: 0,
      endLine: 0,
    };
  return unknown();
}

/** `WHERE` at the top level (not inside a subquery in the SET list). */
function hasTopLevelWhere(tokens: Token[]): boolean {
  let depth = 0;
  for (const t of tokens) {
    if (t.type === "punct" && t.value === "(") depth++;
    if (t.type === "punct" && t.value === ")") depth--;
    if (depth === 0 && t.type === "word" && t.value === "WHERE") return true;
  }
  return false;
}

export function parseStatement(raw: RawStatement, dialect: Dialect): Statement {
  const stmt = parseStatementTokens(raw.tokens, dialect);
  return { ...stmt, line: raw.startLine, endLine: raw.endLine };
}
