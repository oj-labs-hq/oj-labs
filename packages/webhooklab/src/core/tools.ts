import type { CapturedRequest } from "./types.js";

/** Headers that describe a single hop and must not be replayed or forwarded. */
export const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

export function bodyBuffer(req: CapturedRequest): Buffer {
  return Buffer.from(req.body, "base64");
}

export function bodyText(req: CapturedRequest): { text: string; binary: boolean } {
  const buf = bodyBuffer(req);
  const text = buf.toString("utf8");
  const binary =
    Buffer.from(text, "utf8").length !== buf.length || /[\u0000-\u0008\u000e-\u001f]/.test(text);
  return binary ? { text: buf.toString("base64"), binary } : { text, binary };
}

export interface Fixture {
  webhooklab: 1;
  id: string;
  method: string;
  url: string;
  headers: Array<[string, string]>;
  body: string;
  bodyEncoding: "utf8" | "base64";
  receivedAt: string;
}

/** A portable, reproducible representation of a request for test suites. */
export function toFixture(req: CapturedRequest): Fixture {
  const { text, binary } = bodyText(req);
  return {
    webhooklab: 1,
    id: req.id,
    method: req.method,
    url: req.url,
    headers: req.headers,
    body: text,
    bodyEncoding: binary ? "base64" : "utf8",
    receivedAt: req.receivedAt,
  };
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function toCurl(req: CapturedRequest, target: string): string {
  const parts = [`curl -X ${req.method} ${shellQuote(target)}`];
  for (const [k, v] of req.headers)
    if (!HOP_BY_HOP.has(k.toLowerCase())) parts.push(`-H ${shellQuote(`${k}: ${v}`)}`);
  const { text, binary } = bodyText(req);
  if (req.bodySize > 0)
    parts.push(
      binary
        ? `--data-binary @body.bin  # body is binary; export as fixture to get the bytes`
        : `--data-binary ${shellQuote(text)}`,
    );
  return parts.join(" \\\n  ");
}

export function toHttpFile(req: CapturedRequest, target: string): string {
  const lines = [`${req.method} ${target}`];
  for (const [k, v] of req.headers) if (!HOP_BY_HOP.has(k.toLowerCase())) lines.push(`${k}: ${v}`);
  lines.push("", bodyText(req).text);
  return lines.join("\n");
}

export type JsonChange = {
  path: string;
  kind: "added" | "removed" | "changed";
  before?: unknown;
  after?: unknown;
};

/** Structural JSON diff (paths in dot/bracket notation). Arrays compare by index. */
export function diffJson(a: unknown, b: unknown, path = "$", out: JsonChange[] = []): JsonChange[] {
  if (Object.is(a, b)) return out;
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
  if (isObj(a) && isObj(b) && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of [...keys].sort()) {
      const p = Array.isArray(a)
        ? `${path}[${k}]`
        : /^[A-Za-z_$][\w$]*$/.test(k)
          ? `${path}.${k}`
          : `${path}[${JSON.stringify(k)}]`;
      if (!(k in a)) out.push({ path: p, kind: "added", after: b[k] });
      else if (!(k in b)) out.push({ path: p, kind: "removed", before: a[k] });
      else diffJson(a[k], b[k], p, out);
    }
    return out;
  }
  out.push({ path, kind: "changed", before: a, after: b });
  return out;
}

export interface RequestComparison {
  method: { a: string; b: string } | null;
  path: { a: string; b: string } | null;
  headers: Array<{ name: string; a?: string; b?: string }>;
  body: { type: "json"; changes: JsonChange[] } | { type: "text"; equal: boolean };
}

/** Compares two requests: useful for "why did this one fail when that one worked?". */
export function compareRequests(
  a: CapturedRequest,
  b: CapturedRequest,
  ignoreHeaders: string[] = ["date", "x-request-id", "user-agent"],
): RequestComparison {
  const ignore = new Set(
    [...ignoreHeaders, "content-length", "host", "connection"].map((h) => h.toLowerCase()),
  );
  const map = (r: CapturedRequest) =>
    new Map(
      r.headers.filter(([k]) => !ignore.has(k.toLowerCase())).map(([k, v]) => [k.toLowerCase(), v]),
    );
  const ha = map(a);
  const hb = map(b);
  const headers: RequestComparison["headers"] = [];
  for (const name of [...new Set([...ha.keys(), ...hb.keys()])].sort()) {
    if (ha.get(name) !== hb.get(name)) headers.push({ name, a: ha.get(name), b: hb.get(name) });
  }
  const ta = bodyText(a).text;
  const tb = bodyText(b).text;
  let body: RequestComparison["body"];
  try {
    body = { type: "json", changes: diffJson(JSON.parse(ta), JSON.parse(tb)) };
  } catch {
    body = { type: "text", equal: ta === tb };
  }
  return {
    method: a.method === b.method ? null : { a: a.method, b: b.method },
    path: a.path === b.path ? null : { a: a.path, b: b.path },
    headers,
    body,
  };
}
