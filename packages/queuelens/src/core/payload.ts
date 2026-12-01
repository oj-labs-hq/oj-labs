import { redact } from "@oj-labs/shared";
import type { PayloadVisibility } from "./types.js";

/**
 * Applies the payload visibility policy. Job payloads often contain personal data (emails,
 * addresses, tokens), so the default `keys` mode shows only structure and types:
 *   { to: "<string>", amount: "<number>", items: ["<object>", …] }
 */
export function applyVisibility(
  data: unknown,
  mode: PayloadVisibility,
  extraKeys: string[] = [],
): unknown {
  if (mode === "full") return data;
  if (mode === "redacted") return redact(data, { keys: extraKeys });
  const shape = (v: unknown, depth: number): unknown => {
    if (v === null) return null;
    if (Array.isArray(v))
      return depth > 6
        ? "<array>"
        : v
            .slice(0, 5)
            .map((x) => shape(x, depth + 1))
            .concat(v.length > 5 ? [`… ${v.length - 5} more`] : []);
    if (typeof v === "object") {
      if (depth > 6) return "<object>";
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, shape(x, depth + 1)]),
      );
    }
    return `<${typeof v}>`;
  };
  return shape(data, 0);
}
