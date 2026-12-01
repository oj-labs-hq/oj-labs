export interface OJErrorOptions {
  /** Human-oriented next step. Shown under the message in CLI output. */
  hint?: string;
  /** Structured context for debugging. Must not contain secrets; it is passed through `redact`. */
  details?: Record<string, unknown>;
  cause?: unknown;
}

/**
 * Base error for every OJ Labs tool.
 *
 * `code` is a stable identifier (e.g. `MG_CONFIG_INVALID`) that users can search the docs for.
 * Messages may change between releases; codes may not.
 */
export class OJError extends Error {
  readonly code: string;
  readonly hint?: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, options: OJErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "OJError";
    this.code = code;
    this.hint = options.hint;
    this.details = options.details;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function isOJError(value: unknown): value is OJError {
  return value instanceof OJError;
}

/** Normalises anything thrown into a message without leaking stack traces into user output. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Conventional exit codes shared by every OJ Labs CLI. */
export const ExitCode = {
  Success: 0,
  /** The tool ran correctly and found problems at or above the failure threshold. */
  Findings: 1,
  /** Invalid usage or configuration. */
  Usage: 2,
  /** An unexpected internal or environmental failure (I/O, network, database). */
  Internal: 3,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
