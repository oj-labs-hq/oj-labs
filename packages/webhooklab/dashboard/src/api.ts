// Mirrors the server's types; the dashboard is built separately and only talks HTTP/WS.
export interface RecordedResponse {
  status: number;
  headers: Array<[string, string]>;
  bodyPreview?: string;
  bodyEncoding?: "utf8" | "base64";
  durationMs: number;
  source: "forward" | "mock" | "simulated-error" | "error";
  error?: string;
}

export interface CapturedRequest {
  id: string;
  endpoint: string;
  method: string;
  url: string;
  path: string;
  headers: Array<[string, string]>;
  body: string;
  bodySize: number;
  bodyTruncated: boolean;
  contentType?: string;
  receivedAt: string;
  remoteAddress?: string;
  replayOf?: string;
  replayTarget?: string;
  kind: "captured" | "replay";
  response?: RecordedResponse;
  signature?: { provider: string; valid: boolean; reason?: string };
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
  kind: "captured" | "replay";
  replayOf?: string;
  signatureValid?: boolean;
  preview: string;
}

export interface Info {
  version: string;
  captureUrl: string;
  endpoints: Array<{
    name: string;
    path: string;
    forward?: string;
    signature?: string;
    delayMs: number;
    status: number;
  }>;
  retention: { maxRequests: number; maxAgeHours: number };
  persist: boolean;
}

export interface Comparison {
  method: { a: string; b: string } | null;
  path: { a: string; b: string } | null;
  headers: Array<{ name: string; a?: string; b?: string }>;
  body:
    | {
        type: "json";
        changes: Array<{ path: string; kind: string; before?: unknown; after?: unknown }>;
      }
    | { type: "text"; equal: boolean };
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      "x-webhooklab": "1",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok)
    throw new Error(
      data?.hint ? `${data.error} ${data.hint}` : (data?.error ?? `HTTP ${res.status}`),
    );
  return data as T;
}

export const api = {
  info: () => call<Info>("/api/info"),
  list: (params: Record<string, string>) =>
    call<{ items: RequestSummary[]; total: number; nextCursor?: string }>(
      `/api/requests?${new URLSearchParams(params)}`,
    ),
  get: (id: string) => call<CapturedRequest>(`/api/requests/${id}`),
  remove: (id: string) => call<{ deleted: boolean }>(`/api/requests/${id}`, { method: "DELETE" }),
  clear: () => call<{ deleted: number }>("/api/requests", { method: "DELETE" }),
  replay: (id: string, target?: string, resign?: boolean) =>
    call<CapturedRequest>(`/api/requests/${id}/replay`, {
      method: "POST",
      body: JSON.stringify({ target, resign }),
    }),
  compare: (a: string, b: string) => call<Comparison>(`/api/compare?a=${a}&b=${b}`),
  exportText: async (id: string, format: "curl" | "http") =>
    (
      await fetch(`/api/requests/${id}/export?format=${format}`, { credentials: "same-origin" })
    ).text(),
};

export function decodeBody(req: CapturedRequest): { text: string; binary: boolean } {
  const bin = atob(req.body);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return /[\u0000-\u0008\u000e-\u001f]/.test(text)
      ? { text: req.body, binary: true }
      : { text, binary: false };
  } catch {
    return { text: req.body, binary: true };
  }
}
