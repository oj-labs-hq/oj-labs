import { describe, expect, it } from "vitest";
import { createLogger, parseLogLevel, type LogRecord } from "../src/index.js";

function capture() {
  const records: LogRecord[] = [];
  const lines: string[] = [];
  return {
    records,
    lines,
    sink: (r: LogRecord, f: string) => {
      records.push(r);
      lines.push(f);
    },
  };
}

describe("logger", () => {
  it("filters below the configured level", () => {
    const cap = capture();
    const log = createLogger({ name: "t", level: "warn", sink: cap.sink, format: "json" });
    log.info("hidden");
    log.warn("shown");
    expect(cap.records.map((r) => r.msg)).toEqual(["shown"]);
  });

  it("never emits secrets, even when passed directly", () => {
    const cap = capture();
    const log = createLogger({ name: "t", level: "trace", sink: cap.sink, format: "json" });
    log.info("connect postgres://u:pw@h/db", {
      password: "pw",
      headers: { authorization: "Bearer x" },
    });
    const line = cap.lines[0]!;
    expect(line).not.toContain(":pw@");
    expect(line).not.toContain("Bearer x");
    expect(JSON.parse(line).password).toBe("[REDACTED]");
  });

  it("child loggers inherit bindings", () => {
    const cap = capture();
    const log = createLogger({ name: "t", sink: cap.sink, format: "json", level: "info" }).child({
      reqId: "r1",
    });
    log.info("hello");
    expect(cap.records[0]!.reqId).toBe("r1");
  });

  it("parses levels defensively", () => {
    expect(parseLogLevel("DEBUG")).toBe("debug");
    expect(parseLogLevel("nonsense", "warn")).toBe("warn");
  });
});
