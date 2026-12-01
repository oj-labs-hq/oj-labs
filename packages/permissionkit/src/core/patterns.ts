import { ConfigurationError } from "./errors.js";

/**
 * Action and pattern grammar
 *
 *   action  := segment ("." segment)*
 *   segment := [a-zA-Z0-9_-]+ | ":"-free identifier
 *   pattern := action | action ".*" | "*"
 *
 * Wildcards are deliberately restricted to a whole trailing segment. Partial-segment globs
 * (`post*`) and mid-pattern wildcards (`*.delete`) are rejected: they are easy to write by
 * accident and tend to match far more than intended (`post*` would also match `postmaster.*`).
 */
const SEGMENT = /^[A-Za-z0-9_-]+$/;

export function isValidAction(action: unknown): action is string {
  if (typeof action !== "string" || action.length === 0 || action.length > 200) return false;
  return action.split(".").every((s) => SEGMENT.test(s));
}

export interface ParsedPattern {
  raw: string;
  /** Segments before the wildcard (all segments for exact patterns). */
  prefix: string[];
  wildcard: boolean;
}

export function parsePattern(pattern: string, allowGlobalWildcard: boolean): ParsedPattern {
  if (typeof pattern !== "string" || pattern.length === 0) {
    throw new ConfigurationError(
      `Permission pattern must be a non-empty string, received ${JSON.stringify(pattern)}.`,
    );
  }
  if (pattern === "*") {
    if (!allowGlobalWildcard) {
      throw new ConfigurationError(
        'The global wildcard "*" is disabled.',
        'Grant scoped wildcards such as "posts.*", or set allowGlobalWildcard: true if a super-admin role is intended.',
      );
    }
    return { raw: pattern, prefix: [], wildcard: true };
  }
  const segments = pattern.split(".");
  const last = segments[segments.length - 1];
  const wildcard = last === "*";
  const prefix = wildcard ? segments.slice(0, -1) : segments;
  if (prefix.length === 0 || !prefix.every((s) => SEGMENT.test(s))) {
    throw new ConfigurationError(
      `Invalid permission pattern "${pattern}".`,
      'Use dotted names like "posts.update", optionally ending in ".*" (e.g. "posts.*").',
    );
  }
  return { raw: pattern, prefix, wildcard };
}

/**
 * `posts.*` matches `posts.update` and `posts.comments.delete` but not `posts` itself and
 * not `postsarchive.read`. Exact patterns match only the identical action.
 */
export function matches(pattern: ParsedPattern, action: string): boolean {
  if (!pattern.wildcard) return pattern.raw === action;
  if (pattern.prefix.length === 0) return true;
  const segments = action.split(".");
  if (segments.length <= pattern.prefix.length) return false;
  for (let i = 0; i < pattern.prefix.length; i++) {
    if (segments[i] !== pattern.prefix[i]) return false;
  }
  return true;
}
