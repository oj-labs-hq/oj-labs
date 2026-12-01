import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Webhook signature helpers for common providers. Use `verify` in your application's webhook
 * handler and `sign` in tests to produce correctly signed requests.
 *
 * Every comparison is constant-time, and timestamped schemes reject stale signatures to
 * prevent replay attacks (default tolerance: 5 minutes).
 */

export type Provider = "stripe" | "github" | "paystack" | "shopify" | "slack" | "standard" | "hmac";

export const PROVIDERS: Provider[] = [
  "stripe",
  "github",
  "paystack",
  "shopify",
  "slack",
  "standard",
  "hmac",
];

export type HeaderInput =
  Record<string, string | string[] | undefined> | Headers | Array<[string, string]>;

export interface HmacOptions {
  /** Header carrying the signature (generic `hmac` provider). Default: x-signature. */
  header?: string;
  algorithm?: "sha1" | "sha256" | "sha512";
  encoding?: "hex" | "base64";
  /** Prefix before the digest, e.g. "sha256=". */
  prefix?: string;
}

export interface VerifyOptions {
  headers: HeaderInput;
  /** The raw request body, exactly as received. Re-serialised JSON will not verify. */
  body: string | Uint8Array;
  secret: string;
  toleranceSeconds?: number;
  /** Override the clock (seconds since epoch), for tests. */
  now?: number;
  hmac?: HmacOptions;
}

export interface VerifyResult {
  valid: boolean;
  reason?: string;
}

export interface SignOptions {
  body: string | Uint8Array;
  secret: string;
  /** Seconds since epoch. Defaults to now. */
  timestamp?: number;
  /** Message id for Standard Webhooks. */
  id?: string;
  hmac?: HmacOptions;
}

function getHeader(headers: HeaderInput, name: string): string | undefined {
  const lower = name.toLowerCase();
  if (typeof Headers !== "undefined" && headers instanceof Headers)
    return headers.get(lower) ?? undefined;
  if (Array.isArray(headers)) return headers.find(([k]) => k.toLowerCase() === lower)?.[1];
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

const toBuffer = (body: string | Uint8Array) =>
  typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body);

function hmac(
  algorithm: string,
  secret: string | Buffer,
  data: Buffer | string,
  encoding: "hex" | "base64",
): string {
  return createHmac(algorithm, secret).update(data).digest(encoding);
}

/** Constant-time string comparison that does not leak length via early exit. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) {
    timingSafeEqual(ba, ba); // keep timing similar
    return false;
  }
  return timingSafeEqual(ba, bb);
}

function checkTimestamp(ts: number, opts: VerifyOptions): VerifyResult | undefined {
  if (!Number.isFinite(ts)) return { valid: false, reason: "invalid timestamp" };
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const tolerance = opts.toleranceSeconds ?? 300;
  if (Math.abs(now - ts) > tolerance)
    return { valid: false, reason: `timestamp outside tolerance (${tolerance}s)` };
  return undefined;
}

function standardSecret(secret: string): Buffer {
  return secret.startsWith("whsec_")
    ? Buffer.from(secret.slice(6), "base64")
    : Buffer.from(secret, "utf8");
}

export function verify(provider: Provider, opts: VerifyOptions): VerifyResult {
  if (!opts.secret) return { valid: false, reason: "no secret configured" };
  const body = toBuffer(opts.body);
  const h = (name: string) => getHeader(opts.headers, name);

  switch (provider) {
    case "stripe": {
      const header = h("stripe-signature");
      if (!header) return { valid: false, reason: "missing Stripe-Signature header" };
      const parts = header.split(",").map((p) => p.trim().split("=") as [string, string]);
      const t = parts.find(([k]) => k === "t")?.[1];
      const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
      if (!t || sigs.length === 0)
        return { valid: false, reason: "malformed Stripe-Signature header" };
      const expected = hmac(
        "sha256",
        opts.secret,
        Buffer.concat([Buffer.from(`${t}.`), body]),
        "hex",
      );
      if (!sigs.some((s) => safeEqual(s, expected)))
        return { valid: false, reason: "signature mismatch" };
      return checkTimestamp(Number(t), opts) ?? { valid: true };
    }
    case "github": {
      const header = h("x-hub-signature-256");
      if (!header) return { valid: false, reason: "missing X-Hub-Signature-256 header" };
      const expected = `sha256=${hmac("sha256", opts.secret, body, "hex")}`;
      return safeEqual(header, expected)
        ? { valid: true }
        : { valid: false, reason: "signature mismatch" };
    }
    case "paystack": {
      const header = h("x-paystack-signature");
      if (!header) return { valid: false, reason: "missing x-paystack-signature header" };
      return safeEqual(header, hmac("sha512", opts.secret, body, "hex"))
        ? { valid: true }
        : { valid: false, reason: "signature mismatch" };
    }
    case "shopify": {
      const header = h("x-shopify-hmac-sha256");
      if (!header) return { valid: false, reason: "missing X-Shopify-Hmac-Sha256 header" };
      return safeEqual(header, hmac("sha256", opts.secret, body, "base64"))
        ? { valid: true }
        : { valid: false, reason: "signature mismatch" };
    }
    case "slack": {
      const sig = h("x-slack-signature");
      const ts = h("x-slack-request-timestamp");
      if (!sig || !ts)
        return { valid: false, reason: "missing X-Slack-Signature or X-Slack-Request-Timestamp" };
      const expected = `v0=${hmac("sha256", opts.secret, Buffer.concat([Buffer.from(`v0:${ts}:`), body]), "hex")}`;
      if (!safeEqual(sig, expected)) return { valid: false, reason: "signature mismatch" };
      return checkTimestamp(Number(ts), opts) ?? { valid: true };
    }
    case "standard": {
      const id = h("webhook-id");
      const ts = h("webhook-timestamp");
      const sig = h("webhook-signature");
      if (!id || !ts || !sig)
        return {
          valid: false,
          reason: "missing webhook-id, webhook-timestamp or webhook-signature",
        };
      const expected = hmac(
        "sha256",
        standardSecret(opts.secret),
        Buffer.concat([Buffer.from(`${id}.${ts}.`), body]),
        "base64",
      );
      const candidates = sig.split(" ").map((s) => s.split(",")[1] ?? "");
      if (!candidates.some((c) => safeEqual(c, expected)))
        return { valid: false, reason: "signature mismatch" };
      return checkTimestamp(Number(ts), opts) ?? { valid: true };
    }
    case "hmac": {
      const o = opts.hmac ?? {};
      const header = h(o.header ?? "x-signature");
      if (!header) return { valid: false, reason: `missing ${o.header ?? "x-signature"} header` };
      const expected = `${o.prefix ?? ""}${hmac(o.algorithm ?? "sha256", opts.secret, body, o.encoding ?? "hex")}`;
      return safeEqual(header, expected)
        ? { valid: true }
        : { valid: false, reason: "signature mismatch" };
    }
    default:
      return { valid: false, reason: `unknown provider "${String(provider)}"` };
  }
}

/** Produces the headers a provider would send for `body`. Intended for tests and local tooling. */
export function sign(provider: Provider, opts: SignOptions): Record<string, string> {
  const body = toBuffer(opts.body);
  const ts = opts.timestamp ?? Math.floor(Date.now() / 1000);
  switch (provider) {
    case "stripe":
      return {
        "stripe-signature": `t=${ts},v1=${hmac("sha256", opts.secret, Buffer.concat([Buffer.from(`${ts}.`), body]), "hex")}`,
      };
    case "github":
      return { "x-hub-signature-256": `sha256=${hmac("sha256", opts.secret, body, "hex")}` };
    case "paystack":
      return { "x-paystack-signature": hmac("sha512", opts.secret, body, "hex") };
    case "shopify":
      return { "x-shopify-hmac-sha256": hmac("sha256", opts.secret, body, "base64") };
    case "slack":
      return {
        "x-slack-request-timestamp": String(ts),
        "x-slack-signature": `v0=${hmac("sha256", opts.secret, Buffer.concat([Buffer.from(`v0:${ts}:`), body]), "hex")}`,
      };
    case "standard": {
      const id = opts.id ?? `msg_${Math.random().toString(36).slice(2, 14)}`;
      return {
        "webhook-id": id,
        "webhook-timestamp": String(ts),
        "webhook-signature": `v1,${hmac("sha256", standardSecret(opts.secret), Buffer.concat([Buffer.from(`${id}.${ts}.`), body]), "base64")}`,
      };
    }
    case "hmac": {
      const o = opts.hmac ?? {};
      return {
        [(o.header ?? "x-signature").toLowerCase()]:
          `${o.prefix ?? ""}${hmac(o.algorithm ?? "sha256", opts.secret, body, o.encoding ?? "hex")}`,
      };
    }
  }
}

/** Guess the provider from headers, for display purposes only. */
export function detectProvider(headers: HeaderInput): Provider | undefined {
  if (getHeader(headers, "stripe-signature")) return "stripe";
  if (getHeader(headers, "x-hub-signature-256")) return "github";
  if (getHeader(headers, "x-paystack-signature")) return "paystack";
  if (getHeader(headers, "x-shopify-hmac-sha256")) return "shopify";
  if (getHeader(headers, "x-slack-signature")) return "slack";
  if (getHeader(headers, "webhook-signature")) return "standard";
  return undefined;
}
