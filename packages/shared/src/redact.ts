export const REDACTED = "[REDACTED]";

/**
 * Key fragments that indicate a secret. Matching is case-insensitive and ignores `-`/`_`,
 * so `X-Api-Key`, `api_key` and `apiKey` all match `apikey`.
 */
export const DEFAULT_SENSITIVE_KEYS = [
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "apikey",
  "accesskey",
  "privatekey",
  "authorization",
  "cookie",
  "setcookie",
  "credential",
  "session",
  "signature",
  "connectionstring",
  "databaseurl",
  "dsn",
] as const;

export interface RedactOptions {
  /** Additional key fragments to treat as sensitive. */
  keys?: readonly string[];
  /** Maximum depth to walk. Deeper values are replaced with a marker rather than traversed. */
  maxDepth?: number;
}

const normaliseKey = (key: string): string => key.toLowerCase().replace(/[-_\s]/g, "");

export function isSensitiveKey(key: string, extra: readonly string[] = []): boolean {
  const k = normaliseKey(key);
  for (const fragment of [...DEFAULT_SENSITIVE_KEYS, ...extra.map(normaliseKey)]) {
    if (k.includes(fragment)) return true;
  }
  return false;
}

// scheme://user:password@host — keep the user so logs stay useful, drop the password.
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)([^:/?#@\s]+):([^@/?#\s]+)@/gi;

/** Removes passwords embedded in URLs such as `postgres://app:hunter2@db/prod`. */
export function redactUrlCredentials(input: string): string {
  return input.replace(
    URL_CREDENTIALS,
    (_m, scheme: string, user: string) => `${scheme}${user}:${REDACTED}@`,
  );
}

/**
 * Returns a deep copy of `value` with sensitive keys replaced and URL credentials stripped
 * from every string. Cycles are handled; class instances other than plain objects, arrays,
 * Maps, Dates and Errors are converted to strings.
 */
export function redact<T>(value: T, options: RedactOptions = {}): T {
  const extra = options.keys ?? [];
  const maxDepth = options.maxDepth ?? 12;
  const seen = new WeakSet<object>();

  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return redactUrlCredentials(v);
    if (v === null || typeof v !== "object") return v;
    if (depth > maxDepth) return "[Truncated]";
    if (seen.has(v)) return "[Circular]";
    seen.add(v);

    if (v instanceof Date) return v;
    if (v instanceof Error) {
      return { name: v.name, message: redactUrlCredentials(v.message) };
    }
    if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
    if (v instanceof Map) {
      const out: Record<string, unknown> = {};
      for (const [k, val] of v) {
        const key = String(k);
        out[key] = isSensitiveKey(key, extra) ? REDACTED : walk(val, depth + 1);
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] =
        isSensitiveKey(k, extra) && val !== undefined && val !== null
          ? REDACTED
          : walk(val, depth + 1);
    }
    return out;
  };

  return walk(value, 0) as T;
}

/** Masks a secret value for display, keeping a short prefix so users can tell keys apart. */
export function maskSecret(value: string, visible = 0): string {
  if (value.length === 0) return "";
  if (visible <= 0 || value.length <= visible * 2) return "•".repeat(Math.min(8, value.length));
  return `${value.slice(0, visible)}${"•".repeat(6)}`;
}
