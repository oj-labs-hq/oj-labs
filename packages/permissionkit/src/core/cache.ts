import type { Decision } from "./types.js";

interface Entry {
  decision: Decision;
  expiresAt: number;
}

/**
 * A small LRU + TTL cache for decisions. Map preserves insertion order, so re-inserting on
 * read moves an entry to the "most recent" end and the first key is always the oldest.
 */
export class DecisionCache {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): Decision | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.decision;
  }

  set(key: string, decision: Decision): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, { decision, expiresAt: this.now() + this.ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** Drops every decision involving the given subject, or everything when omitted. */
  invalidate(subjectId?: string): number {
    if (subjectId === undefined) {
      const n = this.entries.size;
      this.entries.clear();
      return n;
    }
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.decision.subjectId === subjectId) {
        this.entries.delete(key);
        removed++;
      }
    }
    return removed;
  }

  get size(): number {
    return this.entries.size;
  }
}
