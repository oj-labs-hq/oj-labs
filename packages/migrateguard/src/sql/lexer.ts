import type { Dialect } from "../core/types.js";

export type TokenType =
  | "word" // keywords and unquoted identifiers
  | "quoted" // "ident", `ident`, [ident]
  | "string" // 'text', E'text', $tag$text$tag$
  | "number"
  | "punct" // ( ) , ; . = etc.
  | "operator";

export interface Token {
  type: TokenType;
  /** Raw source text of the token. */
  raw: string;
  /** Normalised value: upper-cased for words, unquoted for identifiers and strings. */
  value: string;
  line: number;
  column: number;
  offset: number;
}

export interface LexError {
  message: string;
  line: number;
  column: number;
}

export interface LexResult {
  tokens: Token[];
  errors: LexError[];
}

const isWordStart = (ch: string) => /[A-Za-z_\u0080-￿]/.test(ch);
const isWordPart = (ch: string) => /[A-Za-z0-9_$\u0080-￿]/.test(ch);
const isDigit = (ch: string) => ch >= "0" && ch <= "9";

/**
 * A dialect-aware SQL tokenizer. It does not try to understand SQL — that is the parser's
 * job — but it must get the hard lexical cases right so the parser never sees a semicolon
 * that lives inside a string, comment or function body:
 *
 *  - `--` and `#` (MySQL) line comments, `/* *\/` block comments (nested in PostgreSQL)
 *  - single-quoted strings with doubled-quote escapes, backslash escapes in MySQL / E''
 *  - PostgreSQL dollar-quoted strings (`$$ ... $$`, `$body$ ... $body$`)
 *  - double-quoted, backtick and bracket identifiers
 *
 * Line and column numbers are 1-based and refer to the original file.
 */
export function tokenize(sql: string, dialect: Dialect): LexResult {
  const tokens: Token[] = [];
  const errors: LexError[] = [];
  let i = 0;
  let line = 1;
  let col = 1;

  const advance = (n: number) => {
    for (let k = 0; k < n && i < sql.length; k++) {
      if (sql[i] === "\n") {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  const push = (
    type: TokenType,
    start: number,
    startLine: number,
    startCol: number,
    value: string,
  ) => {
    tokens.push({
      type,
      raw: sql.slice(start, i),
      value,
      line: startLine,
      column: startCol,
      offset: start,
    });
  };

  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1] ?? "";
    const start = i;
    const sl = line;
    const sc = col;

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "﻿") {
      advance(1);
      continue;
    }

    // Line comments
    if ((ch === "-" && next === "-") || (ch === "#" && dialect === "mysql")) {
      while (i < sql.length && sql[i] !== "\n") advance(1);
      continue;
    }

    // Block comments (PostgreSQL allows nesting)
    if (ch === "/" && next === "*") {
      advance(2);
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          advance(2);
        } else if (dialect === "postgres" && sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          advance(2);
        } else {
          advance(1);
        }
      }
      if (depth > 0) errors.push({ message: "Unterminated block comment", line: sl, column: sc });
      continue;
    }

    // Dollar-quoted strings: $$...$$ or $tag$...$tag$
    if (ch === "$" && dialect === "postgres") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 64));
      if (m) {
        const tag = m[0];
        const close = sql.indexOf(tag, i + tag.length);
        if (close === -1) {
          errors.push({
            message: `Unterminated dollar-quoted string ${tag}`,
            line: sl,
            column: sc,
          });
          advance(sql.length - i);
          push("string", start, sl, sc, sql.slice(start + tag.length));
          continue;
        }
        const body = sql.slice(i + tag.length, close);
        advance(close + tag.length - i);
        push("string", start, sl, sc, body);
        continue;
      }
      // `$1` positional parameter
      if (isDigit(next)) {
        advance(1);
        while (i < sql.length && isDigit(sql[i]!)) advance(1);
        push("operator", start, sl, sc, sql.slice(start, i));
        continue;
      }
    }

    // Strings: '...', E'...', N'...', X'...', B'...'
    const prefixed = /[EeNnXxBb]/.test(ch) && next === "'";
    if (ch === "'" || prefixed) {
      const backslashEscapes = dialect === "mysql" || ch === "E" || ch === "e";
      advance(prefixed ? 2 : 1);
      let value = "";
      let closed = false;
      while (i < sql.length) {
        const c = sql[i]!;
        if (backslashEscapes && c === "\\" && i + 1 < sql.length) {
          value += sql[i + 1];
          advance(2);
          continue;
        }
        if (c === "'") {
          if (sql[i + 1] === "'") {
            value += "'";
            advance(2);
            continue;
          }
          advance(1);
          closed = true;
          break;
        }
        value += c;
        advance(1);
      }
      if (!closed) errors.push({ message: "Unterminated string literal", line: sl, column: sc });
      push("string", start, sl, sc, value);
      continue;
    }

    // Quoted identifiers
    if (ch === '"' || ch === "`" || (ch === "[" && dialect !== "postgres")) {
      const closeCh = ch === "[" ? "]" : ch;
      advance(1);
      let value = "";
      let closed = false;
      while (i < sql.length) {
        const c = sql[i]!;
        if (c === closeCh) {
          if (closeCh !== "]" && sql[i + 1] === closeCh) {
            value += closeCh;
            advance(2);
            continue;
          }
          advance(1);
          closed = true;
          break;
        }
        value += c;
        advance(1);
      }
      if (!closed) errors.push({ message: "Unterminated quoted identifier", line: sl, column: sc });
      push("quoted", start, sl, sc, value);
      continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(next))) {
      while (i < sql.length && /[0-9.eE_xXa-fA-F]/.test(sql[i]!)) {
        // Stop at "e" not followed by digits/sign to avoid swallowing identifiers like 1end
        if ((sql[i] === "e" || sql[i] === "E") && !/[0-9+-]/.test(sql[i + 1] ?? "")) break;
        advance(1);
      }
      push("number", start, sl, sc, sql.slice(start, i));
      continue;
    }

    if (isWordStart(ch)) {
      while (i < sql.length && isWordPart(sql[i]!)) advance(1);
      const raw = sql.slice(start, i);
      push("word", start, sl, sc, raw.toUpperCase());
      continue;
    }

    // Multi-character operators
    const two = ch + next;
    if (["::", "<=", ">=", "<>", "!=", "||", "->", "=>", ":="].includes(two)) {
      advance(2);
      push("operator", start, sl, sc, two);
      continue;
    }

    if ("(),;.".includes(ch)) {
      advance(1);
      push("punct", start, sl, sc, ch);
      continue;
    }

    advance(1);
    push("operator", start, sl, sc, ch);
  }

  return { tokens, errors };
}
