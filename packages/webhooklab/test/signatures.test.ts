import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PROVIDERS,
  detectProvider,
  safeEqual,
  sign,
  verify,
  type Provider,
} from "../src/signatures.js";

const body = JSON.stringify({ id: "evt_1", type: "charge.succeeded", amount: 2000 });
const secret = "whsec_dGVzdC1zZWNyZXQtZm9yLXdlYmhvb2tsYWI=";
const now = 1_760_000_000;

describe("sign → verify round trip", () => {
  it.each(PROVIDERS)("%s", (provider) => {
    const headers = sign(provider as Provider, { body, secret, timestamp: now, id: "msg_1" });
    expect(verify(provider as Provider, { headers, body, secret, now })).toEqual({ valid: true });
  });
});

describe("tampering is detected", () => {
  it.each(PROVIDERS)("%s rejects a modified body and a wrong secret", (provider) => {
    const headers = sign(provider as Provider, { body, secret, timestamp: now, id: "msg_1" });
    expect(
      verify(provider as Provider, { headers, body: body.replace("2000", "1"), secret, now }).valid,
    ).toBe(false);
    expect(
      verify(provider as Provider, { headers, body, secret: "whsec_b3RoZXI=", now }).valid,
    ).toBe(false);
  });
});

describe("provider specifics", () => {
  it("matches Stripe's documented scheme", () => {
    const header = `t=${now},v1=${createHmac("sha256", "sk").update(`${now}.${body}`).digest("hex")}`;
    expect(
      verify("stripe", { headers: { "Stripe-Signature": header }, body, secret: "sk", now }),
    ).toEqual({ valid: true });
  });

  it("rejects stale timestamps (replay protection)", () => {
    const headers = sign("stripe", { body, secret, timestamp: now - 3600 });
    expect(verify("stripe", { headers, body, secret, now })).toMatchObject({
      valid: false,
      reason: expect.stringContaining("tolerance"),
    });
    expect(verify("stripe", { headers, body, secret, now, toleranceSeconds: 7200 }).valid).toBe(
      true,
    );
  });

  it("matches GitHub's sha256= scheme with case-insensitive headers", () => {
    const sig = `sha256=${createHmac("sha256", "gh").update(body).digest("hex")}`;
    expect(
      verify("github", { headers: new Headers({ "X-Hub-Signature-256": sig }), body, secret: "gh" })
        .valid,
    ).toBe(true);
  });

  it("uses SHA-512 for Paystack", () => {
    const sig = createHmac("sha512", "ps").update(body).digest("hex");
    expect(
      verify("paystack", { headers: [["x-paystack-signature", sig]], body, secret: "ps" }).valid,
    ).toBe(true);
  });

  it("decodes whsec_ secrets for Standard Webhooks and accepts multiple signatures", () => {
    const headers = sign("standard", { body, secret, timestamp: now, id: "msg_2" });
    headers["webhook-signature"] = `v1,bogus ${headers["webhook-signature"]}`;
    expect(verify("standard", { headers, body, secret, now }).valid).toBe(true);
  });

  it("supports a configurable generic HMAC", () => {
    const opts = {
      header: "X-Acme-Sig",
      algorithm: "sha1" as const,
      encoding: "base64" as const,
      prefix: "sha1=",
    };
    const headers = sign("hmac", { body, secret: "k", hmac: opts });
    expect(Object.keys(headers)).toEqual(["x-acme-sig"]);
    expect(verify("hmac", { headers, body, secret: "k", hmac: opts }).valid).toBe(true);
  });

  it("verifies exact bytes (binary bodies)", () => {
    const raw = new Uint8Array([0, 255, 10, 13, 1]);
    const headers = sign("github", { body: raw, secret: "s" });
    expect(verify("github", { headers, body: raw, secret: "s" }).valid).toBe(true);
  });

  it("explains missing headers and empty secrets", () => {
    expect(verify("stripe", { headers: {}, body, secret: "s" }).reason).toContain("missing");
    expect(verify("github", { headers: {}, body, secret: "" }).reason).toBe("no secret configured");
    expect(
      verify("stripe", { headers: { "stripe-signature": "garbage" }, body, secret: "s" }).reason,
    ).toContain("malformed");
  });

  it("detects the provider from headers", () => {
    expect(detectProvider(sign("shopify", { body, secret: "s" }))).toBe("shopify");
    expect(detectProvider({ "content-type": "application/json" })).toBeUndefined();
  });

  it("compares in constant time and handles different lengths", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
