import { describe, expect, it } from "vitest";
import {
  OJError,
  REDACTED,
  colors,
  formatDuration,
  isSensitiveKey,
  maskSecret,
  redact,
  redactUrlCredentials,
  stripAnsi,
  table,
  wrap,
} from "../src/index.js";

describe("redact", () => {
  it("redacts sensitive keys regardless of casing and separators", () => {
    const out = redact({
      user: "sam",
      password: "hunter2",
      "X-Api-Key": "abc",
      nested: { authToken: "t", list: [{ client_secret: "s" }] },
    });
    expect(out).toEqual({
      user: "sam",
      password: REDACTED,
      "X-Api-Key": REDACTED,
      nested: { authToken: REDACTED, list: [{ client_secret: REDACTED }] },
    });
  });

  it("strips passwords from connection strings anywhere in strings", () => {
    expect(redactUrlCredentials("connecting to postgres://app:s3cr3t@db.internal:5432/prod")).toBe(
      `connecting to postgres://app:${REDACTED}@db.internal:5432/prod`,
    );
    expect(redact({ msg: "mysql://root:pw@localhost/db" })).toEqual({
      msg: `mysql://root:${REDACTED}@localhost/db`,
    });
  });

  it("does not mutate input and survives cycles", () => {
    const input: Record<string, unknown> = { token: "x" };
    input.self = input;
    const out = redact(input);
    expect(input.token).toBe("x");
    expect(out.self).toBe("[Circular]");
  });

  it("supports custom keys", () => {
    expect(isSensitiveKey("ssn", ["ssn"])).toBe(true);
    expect(redact({ ssn: "1" }, { keys: ["ssn"] })).toEqual({ ssn: REDACTED });
  });

  it("masks secrets without revealing short values", () => {
    expect(maskSecret("abc", 4)).toBe("•••");
    expect(maskSecret("sk_live_1234567890", 4)).toBe("sk_l••••••");
  });
});

describe("OJError", () => {
  it("serialises code, hint and details", () => {
    const err = new OJError("X_FAIL", "it failed", { hint: "try again", details: { a: 1 } });
    expect(err.toJSON()).toEqual({
      name: "OJError",
      code: "X_FAIL",
      message: "it failed",
      hint: "try again",
      details: { a: 1 },
    });
  });
});

describe("terminal", () => {
  it("aligns coloured cells by visible width", () => {
    const c = colors(true);
    const out = table([
      [c.red("CRITICAL"), "a"],
      ["OK", "b"],
    ]);
    const lines = stripAnsi(out).split("\n");
    expect(lines[0]).toBe("CRITICAL  a");
    expect(lines[1]).toBe("OK        b");
  });

  it("wraps text", () => {
    expect(wrap("one two three four", 9, "  ")).toBe("one two\n  three\n  four");
  });

  it("formats durations", () => {
    expect(formatDuration(12.4)).toBe("12ms");
    expect(formatDuration(1500)).toBe("1.50s");
    expect(formatDuration(125_000)).toBe("2m 5s");
  });
});
