import { colors, redact } from "@oj-labs/shared";

export type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "silent";

const LEVEL_VALUE: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  silent: Infinity,
};

export interface LogRecord {
  time: string;
  level: Exclude<LogLevel, "silent">;
  name: string;
  msg: string;
  [key: string]: unknown;
}

export type LogSink = (record: LogRecord, formatted: string) => void;

export interface LoggerOptions {
  name: string;
  level?: LogLevel;
  /** `json` emits one object per line (for log shippers); `pretty` is for humans. */
  format?: "json" | "pretty";
  /** Extra key fragments to redact in addition to the defaults (passwords, tokens, ...). */
  redactKeys?: string[];
  /** Fields attached to every record. */
  bindings?: Record<string, unknown>;
  /** Where records go. Defaults to stderr so stdout stays clean for machine-readable output. */
  sink?: LogSink;
  color?: boolean;
}

export interface Logger {
  readonly level: LogLevel;
  trace(msg: string, fields?: Record<string, unknown>): void;
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
  isEnabled(level: LogLevel): boolean;
}

export function parseLogLevel(value: string | undefined, fallback: LogLevel = "info"): LogLevel {
  if (!value) return fallback;
  const v = value.toLowerCase();
  return v in LEVEL_VALUE ? (v as LogLevel) : fallback;
}

const defaultSink: LogSink = (_record, formatted) => {
  process.stderr.write(`${formatted}\n`);
};

export function createLogger(options: LoggerOptions): Logger {
  const level = options.level ?? parseLogLevel(process.env.OJ_LOG_LEVEL ?? process.env.LOG_LEVEL);
  const format = options.format ?? (process.env.OJ_LOG_FORMAT === "json" ? "json" : "pretty");
  const sink = options.sink ?? defaultSink;
  const c = colors(options.color);
  const bindings = options.bindings ?? {};

  const levelColor: Record<LogRecord["level"], (s: string) => string> = {
    trace: c.gray,
    debug: c.gray,
    info: c.cyan,
    warn: c.yellow,
    error: c.red,
  };

  const emit = (lvl: LogRecord["level"], msg: string, fields?: Record<string, unknown>) => {
    if (LEVEL_VALUE[lvl] < LEVEL_VALUE[level]) return;
    // Redaction happens once, here, so no call site can forget it.
    const safe = redact({ ...bindings, ...(fields ?? {}) }, { keys: options.redactKeys });
    const record: LogRecord = {
      time: new Date().toISOString(),
      level: lvl,
      name: options.name,
      msg: redact(msg),
      ...safe,
    };
    let formatted: string;
    if (format === "json") {
      formatted = JSON.stringify(record);
    } else {
      const extra = Object.keys(safe).length > 0 ? ` ${c.dim(JSON.stringify(safe))}` : "";
      formatted = `${c.dim(record.time.slice(11, 23))} ${levelColor[lvl](lvl.toUpperCase().padEnd(5))} ${c.dim(`[${options.name}]`)} ${record.msg}${extra}`;
    }
    sink(record, formatted);
  };

  return {
    level,
    trace: (m, f) => emit("trace", m, f),
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    isEnabled: (l) => LEVEL_VALUE[l] >= LEVEL_VALUE[level] && l !== "silent",
    child: (extra) =>
      createLogger({ ...options, level, format, sink, bindings: { ...bindings, ...extra } }),
  };
}

/** A logger that discards everything; handy default for libraries. */
export const silentLogger: Logger = createLogger({
  name: "silent",
  level: "silent",
  sink: () => {},
});
