import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { CapturedRequest, ListQuery, ListResult, RequestSummary } from "./types.js";

export interface RetentionPolicy {
  /** Keep at most this many requests (oldest are deleted first). */
  maxRequests: number;
  /** Delete requests older than this many hours. 0 disables age-based cleanup. */
  maxAgeHours: number;
}

let lastIdTime = 0;

/**
 * Sortable, unique ids: evt_<time base36><random>. Within a process, each id sorts strictly
 * after the previous one: when the clock hasn't advanced (or went backwards), the time part is
 * bumped one past the last id's, so ids made in the same millisecond keep creation order instead
 * of sorting by their random suffix. The time part is a logical clock that can run slightly ahead
 * of the wall clock under bursts; nothing reads time from it (age retention uses receivedAt).
 */
export function newEventId(now = Date.now()): string {
  const time = now > lastIdTime ? now : lastIdTime + 1;
  lastIdTime = time;
  return `evt_${time.toString(36).padStart(9, "0")}${randomBytes(5).toString("hex")}`;
}

const ID_RE = /^evt_[0-9a-z]{9,}[0-9a-f]{10}$/;
export const isEventId = (id: string) => ID_RE.test(id);

function preview(req: CapturedRequest): string {
  const raw = Buffer.from(req.body, "base64").subarray(0, 300);
  const text = raw.toString("utf8");
  // Show nothing for binary payloads rather than mojibake.
  return /[\u0000-\u0008\u000e-\u001f]/.test(text)
    ? `<${req.bodySize} bytes binary>`
    : text.replace(/\s+/g, " ").slice(0, 200);
}

export function summarize(req: CapturedRequest): RequestSummary {
  return {
    id: req.id,
    endpoint: req.endpoint,
    method: req.method,
    path: req.path,
    status: req.response?.status,
    durationMs: req.response?.durationMs,
    receivedAt: req.receivedAt,
    bodySize: req.bodySize,
    contentType: req.contentType,
    kind: req.kind,
    replayOf: req.replayOf,
    signatureValid: req.signature?.valid,
    preview: preview(req),
  };
}

export interface RequestStore {
  readonly events: EventEmitter;
  save(req: CapturedRequest): void;
  get(id: string): CapturedRequest | undefined;
  list(query?: ListQuery): ListResult;
  delete(id: string): boolean;
  clear(): number;
  prune(now?: number): number;
  endpoints(): Array<{ name: string; count: number }>;
  /** Re-read the backing storage (used by standalone dashboards watching another process). */
  refresh(): RequestSummary[];
}

function matches(
  s: RequestSummary,
  full: () => CapturedRequest | undefined,
  q: ListQuery,
): boolean {
  if (q.endpoint && s.endpoint !== q.endpoint) return false;
  if (q.method && s.method !== q.method.toUpperCase()) return false;
  if (q.kind && s.kind !== q.kind) return false;
  if (q.status) {
    const m = /^([1-5])xx$/i.exec(q.status);
    if (
      m ? !s.status || Math.floor(s.status / 100) !== Number(m[1]) : String(s.status) !== q.status
    )
      return false;
  }
  if (q.search) {
    const needle = q.search.toLowerCase();
    if (
      s.id.includes(needle) ||
      s.path.toLowerCase().includes(needle) ||
      s.preview.toLowerCase().includes(needle)
    )
      return true;
    const req = full();
    if (!req) return false;
    if (req.headers.some(([k, v]) => `${k}: ${v}`.toLowerCase().includes(needle))) return true;
    // Fall back to the full body for search; bounded by the per-request body limit.
    return Buffer.from(req.body, "base64").toString("utf8").toLowerCase().includes(needle);
  }
  return true;
}

/**
 * Stores each request as one JSON file under `<dir>/requests/`, with an in-memory index of
 * summaries for fast listing. Writes are atomic (write to temp, then rename) so a reader in
 * another process never sees a half-written file.
 */
export class FileRequestStore implements RequestStore {
  readonly events = new EventEmitter();
  private readonly dir: string;
  private index: RequestSummary[] = []; // sorted newest first
  private readonly cache = new Map<string, CapturedRequest>();

  constructor(
    baseDir: string,
    readonly retention: RetentionPolicy,
  ) {
    this.dir = join(baseDir, "requests");
    mkdirSync(this.dir, { recursive: true });
    this.refresh();
  }

  refresh(): RequestSummary[] {
    const known = new Set(this.index.map((s) => s.id));
    const added: RequestSummary[] = [];
    const next: RequestSummary[] = [];
    for (const file of readdirSync(this.dir)) {
      if (!file.endsWith(".json")) continue;
      const id = file.slice(0, -5);
      if (!isEventId(id)) continue;
      const existing = this.index.find((s) => s.id === id);
      if (existing) {
        next.push(existing);
        continue;
      }
      const req = this.readFile(id);
      if (!req) continue;
      const s = summarize(req);
      next.push(s);
      if (!known.has(id)) added.push(s);
    }
    this.index = next.sort((a, b) => (a.id < b.id ? 1 : -1));
    return added;
  }

  private readFile(id: string): CapturedRequest | undefined {
    try {
      return JSON.parse(readFileSync(join(this.dir, `${id}.json`), "utf8")) as CapturedRequest;
    } catch {
      return undefined; // corrupt or concurrently deleted file: skip it
    }
  }

  save(req: CapturedRequest): void {
    if (!isEventId(req.id)) throw new Error(`invalid event id ${req.id}`);
    const path = join(this.dir, `${req.id}.json`);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(req));
    renameSync(tmp, path);
    this.cache.set(req.id, req);
    const s = summarize(req);
    const idx = this.index.findIndex((x) => x.id === req.id);
    if (idx >= 0) this.index[idx] = s;
    else {
      this.index.unshift(s);
      this.index.sort((a, b) => (a.id < b.id ? 1 : -1));
    }
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value!);
    this.events.emit(idx >= 0 ? "updated" : "saved", s);
    this.prune();
  }

  get(id: string): CapturedRequest | undefined {
    if (!isEventId(id)) return undefined; // also prevents path traversal via crafted ids
    return (
      this.cache.get(id) ??
      (existsSync(join(this.dir, `${id}.json`)) ? this.readFile(id) : undefined)
    );
  }

  list(query: ListQuery = {}): ListResult {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
    let candidates = this.index;
    if (query.before) {
      const pos = candidates.findIndex((s) => s.id === query.before);
      candidates =
        pos >= 0 ? candidates.slice(pos + 1) : candidates.filter((s) => s.id < query.before!);
    }
    const filtered = candidates.filter((s) => matches(s, () => this.get(s.id), query));
    const items = filtered.slice(0, limit);
    return {
      items,
      total: filtered.length,
      nextCursor: filtered.length > limit ? items[items.length - 1]?.id : undefined,
    };
  }

  delete(id: string): boolean {
    if (!isEventId(id)) return false;
    const before = this.index.length;
    this.index = this.index.filter((s) => s.id !== id);
    this.cache.delete(id);
    rmSync(join(this.dir, `${id}.json`), { force: true });
    const removed = this.index.length < before;
    if (removed) this.events.emit("deleted", id);
    return removed;
  }

  clear(): number {
    const n = this.index.length;
    for (const s of [...this.index]) rmSync(join(this.dir, `${s.id}.json`), { force: true });
    this.index = [];
    this.cache.clear();
    this.events.emit("cleared");
    return n;
  }

  prune(now = Date.now()): number {
    let removed = 0;
    const { maxRequests, maxAgeHours } = this.retention;
    if (maxAgeHours > 0) {
      const cutoff = now - maxAgeHours * 3_600_000;
      for (const s of [...this.index])
        if (Date.parse(s.receivedAt) < cutoff && this.delete(s.id)) removed++;
    }
    while (this.index.length > maxRequests) {
      const oldest = this.index[this.index.length - 1]!;
      if (this.delete(oldest.id)) removed++;
      else break;
    }
    return removed;
  }

  endpoints(): Array<{ name: string; count: number }> {
    const counts = new Map<string, number>();
    for (const s of this.index) counts.set(s.endpoint, (counts.get(s.endpoint) ?? 0) + 1);
    return [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}

/** Non-persistent store: nothing touches disk (`--no-persist`, tests). */
export class MemoryRequestStore implements RequestStore {
  readonly events = new EventEmitter();
  private readonly items = new Map<string, CapturedRequest>();
  constructor(readonly retention: RetentionPolicy) {}

  save(req: CapturedRequest) {
    const existed = this.items.has(req.id);
    this.items.set(req.id, req);
    this.events.emit(existed ? "updated" : "saved", summarize(req));
    this.prune();
  }
  get(id: string) {
    return this.items.get(id);
  }
  private sorted() {
    return [...this.items.values()].map(summarize).sort((a, b) => (a.id < b.id ? 1 : -1));
  }
  list(query: ListQuery = {}): ListResult {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
    let all = this.sorted();
    if (query.before) all = all.filter((s) => s.id < query.before!);
    const filtered = all.filter((s) => matches(s, () => this.items.get(s.id), query));
    const items = filtered.slice(0, limit);
    return {
      items,
      total: filtered.length,
      nextCursor: filtered.length > limit ? items[items.length - 1]?.id : undefined,
    };
  }
  delete(id: string) {
    const ok = this.items.delete(id);
    if (ok) this.events.emit("deleted", id);
    return ok;
  }
  clear() {
    const n = this.items.size;
    this.items.clear();
    this.events.emit("cleared");
    return n;
  }
  prune(now = Date.now()) {
    let removed = 0;
    const cutoff =
      this.retention.maxAgeHours > 0 ? now - this.retention.maxAgeHours * 3_600_000 : -Infinity;
    for (const s of this.sorted().reverse()) {
      if (Date.parse(s.receivedAt) < cutoff || this.items.size > this.retention.maxRequests) {
        this.delete(s.id);
        removed++;
      }
    }
    return removed;
  }
  endpoints() {
    const counts = new Map<string, number>();
    for (const r of this.items.values()) counts.set(r.endpoint, (counts.get(r.endpoint) ?? 0) + 1);
    return [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  refresh() {
    return [];
  }
}
