import type { Dialect } from "../core/types.js";
import { tokenize, type LexError, type Token } from "./lexer.js";

export interface RawStatement {
  index: number;
  tokens: Token[];
  /** Source text of the statement, without the trailing delimiter. */
  text: string;
  startLine: number;
  endLine: number;
}

export interface SplitResult {
  statements: RawStatement[];
  errors: LexError[];
}

/**
 * Splits a migration file into statements.
 *
 * Semicolons only end a statement at parenthesis depth 0 and outside compound bodies:
 * SQLite and MySQL triggers/procedures contain `BEGIN ... END` blocks with inner semicolons.
 * MySQL `DELIMITER` directives (as written for the mysql client) are honoured too.
 */
export function splitStatements(sql: string, dialect: Dialect): SplitResult {
  if (dialect === "mysql" && /^\s*DELIMITER\s+/im.test(sql))
    return splitWithDelimiters(sql, dialect);
  return splitTokens(sql, dialect, 0);
}

function splitTokens(sql: string, dialect: Dialect, lineOffset: number): SplitResult {
  const { tokens, errors } = tokenize(sql, dialect);
  const statements: RawStatement[] = [];
  let current: Token[] = [];
  let parenDepth = 0;
  let blockDepth = 0;

  const flush = () => {
    if (current.length === 0) return;
    const first = current[0]!;
    const last = current[current.length - 1]!;
    statements.push({
      index: statements.length,
      tokens: current.map((t) => ({ ...t, line: t.line + lineOffset })),
      text: sql.slice(first.offset, last.offset + last.raw.length),
      startLine: first.line + lineOffset,
      endLine: last.line + lineOffset + (last.raw.match(/\n/g)?.length ?? 0),
    });
    current = [];
  };

  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.type === "punct" && t.value === ";" && parenDepth === 0 && blockDepth === 0) {
      flush();
      continue;
    }
    current.push(t);
    if (t.type === "punct" && t.value === "(") parenDepth++;
    else if (t.type === "punct" && t.value === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (t.type === "word" && isCompoundStatement(current)) {
      if (t.value === "BEGIN" && current.length > 1) blockDepth++;
      else if (t.value === "CASE") blockDepth++;
      else if (t.value === "END") {
        const after = tokens[k + 1];
        const closesOther =
          after?.type === "word" && ["IF", "LOOP", "WHILE", "REPEAT"].includes(after.value);
        if (!closesOther) blockDepth = Math.max(0, blockDepth - 1);
        if (after?.type === "word" && after.value === "CASE") k++; // "END CASE" is one closer
        if (after?.type === "word" && closesOther) {
          current.push(after);
          k++;
        }
      }
    }
  }
  if (parenDepth > 0 && current.length > 0) {
    const first = current[0]!;
    errors.push({
      message: "Unbalanced parentheses",
      line: first.line + lineOffset,
      column: first.column,
    });
  }
  flush();
  return { statements, errors: errors.map((e) => ({ ...e, line: e.line + lineOffset })) };
}

/** Trigger, procedure and function bodies can contain BEGIN ... END blocks with semicolons. */
function isCompoundStatement(tokens: Token[]): boolean {
  if (tokens[0]?.value !== "CREATE") return false;
  for (let i = 1; i < Math.min(tokens.length, 8); i++) {
    const v = tokens[i]!.value;
    if (v === "TRIGGER" || v === "PROCEDURE" || v === "FUNCTION" || v === "EVENT") return true;
  }
  return false;
}

function splitWithDelimiters(sql: string, dialect: Dialect): SplitResult {
  const lines = sql.split(/\r?\n/);
  const statements: RawStatement[] = [];
  const errors: LexError[] = [];
  let delimiter = ";";
  let buffer: string[] = [];
  let bufferStart = 0;

  const flushChunk = (chunk: string, startLine: number) => {
    const res =
      delimiter === ";"
        ? splitTokens(chunk, dialect, startLine)
        : splitTokens(chunk.replace(/;\s*$/, ""), dialect, startLine);
    if (delimiter === ";") {
      for (const s of res.statements) statements.push({ ...s, index: statements.length });
    } else {
      // With a custom delimiter the whole chunk is one statement.
      const { tokens } = tokenize(chunk, dialect);
      if (tokens.length > 0) {
        const first = tokens[0]!;
        const last = tokens[tokens.length - 1]!;
        statements.push({
          index: statements.length,
          tokens: tokens.map((t) => ({ ...t, line: t.line + startLine })),
          text: chunk.slice(first.offset, last.offset + last.raw.length).trim(),
          startLine: first.line + startLine,
          endLine: last.line + startLine,
        });
      }
    }
    errors.push(...res.errors);
  };

  lines.forEach((lineText, idx) => {
    const m = /^\s*DELIMITER\s+(\S+)\s*$/i.exec(lineText);
    if (m) {
      if (buffer.length) flushChunk(buffer.join("\n"), bufferStart);
      buffer = [];
      delimiter = m[1]!;
      bufferStart = idx + 1;
      return;
    }
    if (delimiter !== ";" && lineText.trimEnd().endsWith(delimiter)) {
      buffer.push(lineText.trimEnd().slice(0, -delimiter.length));
      flushChunk(buffer.join("\n"), bufferStart);
      buffer = [];
      bufferStart = idx + 1;
      return;
    }
    if (buffer.length === 0) bufferStart = idx;
    buffer.push(lineText);
  });
  if (buffer.join("").trim()) flushChunk(buffer.join("\n"), bufferStart);
  return { statements, errors };
}
