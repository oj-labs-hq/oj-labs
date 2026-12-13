import { describe, expect, it } from "vitest";
import { isEventId, newEventId } from "../src/core/store.js";

describe("newEventId", () => {
  it("sorts in creation order, even within the same millisecond", () => {
    const ids = Array.from({ length: 10_000 }, () => newEventId());
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
    expect(ids.every(isEventId)).toBe(true);
  });

  it("stays monotonic when given the same or an earlier timestamp", () => {
    const now = Date.now() + 60_000;
    const ids = [newEventId(now), newEventId(now), newEventId(now - 5_000), newEventId(now)];
    expect([...ids].sort()).toEqual(ids);
    expect(ids.every(isEventId)).toBe(true);
  });

  it("keeps the evt_<9+ base36 time><10 hex> shape that persisted ids use", () => {
    expect(newEventId()).toMatch(/^evt_[0-9a-z]{9,}[0-9a-f]{10}$/);
    expect(isEventId("evt_00000000100000000000")).toBe(true);
  });
});
