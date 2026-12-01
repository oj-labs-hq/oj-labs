import type { Provider } from "../signatures.js";

export interface RecordedResponse {
  status: number;
  headers: Array<[string, string]>;
  /** First 64 KB of the response body, UTF-8 decoded (binary bodies are base64 and flagged). */
  bodyPreview?: string;
  bodyEncoding?: "utf8" | "base64";
  durationMs: number;
  /** Where the response came from. */
  source: "forward" | "mock" | "simulated-error" | "error";
  error?: string;
}

export interface CapturedRequest {
  id: string;
  endpoint: string;
  method: string;
  /** Path including the query string, exactly as received. */
  url: string;
  path: string;
  /** Headers in received order, duplicates preserved. */
  headers: Array<[string, string]>;
  /** Raw body, base64-encoded so binary payloads and exact bytes survive storage. */
  body: string;
  bodySize: number;
  bodyTruncated: boolean;
  contentType?: string;
  receivedAt: string;
  remoteAddress?: string;
  /** Set on replays: the id of the original request. Replays are never confused with originals. */
  replayOf?: string;
  /** Where a replay was sent. */
  replayTarget?: string;
  kind: "captured" | "replay";
  response?: RecordedResponse;
  signature?: { provider: Provider; valid: boolean; reason?: string };
}

export interface RequestSummary {
  id: string;
  endpoint: string;
  method: string;
  path: string;
  status?: number;
  durationMs?: number;
  receivedAt: string;
  bodySize: number;
  contentType?: string;
  kind: CapturedRequest["kind"];
  replayOf?: string;
  signatureValid?: boolean;
  /** Short body excerpt for list views and search. */
  preview: string;
}

export interface ListQuery {
  endpoint?: string;
  method?: string;
  /** Exact status, or a class such as "2xx", "4xx", "5xx". */
  status?: string;
  kind?: CapturedRequest["kind"];
  /** Case-insensitive search across path, headers and body preview. */
  search?: string;
  limit?: number;
  /** Return items received before this id (cursor pagination, newest first). */
  before?: string;
}

export interface ListResult {
  items: RequestSummary[];
  total: number;
  nextCursor?: string;
}
