import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { sign, verify, type Provider } from "../signatures.js";
import type { EndpointConfig, WebhookLabConfig } from "../core/config.js";
import { newEventId, type RequestStore } from "../core/store.js";
import { HOP_BY_HOP, bodyBuffer } from "../core/tools.js";
import type { CapturedRequest, RecordedResponse } from "../core/types.js";
import { OJError } from "@oj-labs/shared";

const PREVIEW_BYTES = 64 * 1024;

export interface CaptureDeps {
  config: WebhookLabConfig;
  store: RequestStore;
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  random: () => number;
  onEvent?: (req: CapturedRequest) => void;
}

/** Longest-prefix match so /webhooks/stripe wins over /webhooks. */
export function matchEndpoint(
  endpoints: EndpointConfig[],
  path: string,
): EndpointConfig | undefined {
  let best: EndpointConfig | undefined;
  for (const e of endpoints) {
    const base = e.path.replace(/\/+$/, "") || "/";
    if (path === base || path.startsWith(base === "/" ? "/" : `${base}/`)) {
      if (!best || base.length > best.path.length) best = e;
    }
  }
  return best;
}

function readBody(
  req: IncomingMessage,
  limit: number,
): Promise<{ body: Buffer; truncated: boolean; size: number }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        truncated = true;
        return; // keep draining so the client sees our 413 rather than a reset
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve({ body: Buffer.concat(chunks), truncated, size }));
    req.on("error", reject);
  });
}

function headerPairs(req: IncomingMessage): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    pairs.push([req.rawHeaders[i]!, req.rawHeaders[i + 1]!]);
  return pairs;
}

async function toRecorded(
  res: Response,
  started: number,
  source: RecordedResponse["source"],
): Promise<{ recorded: RecordedResponse; body: Buffer }> {
  const body = Buffer.from(await res.arrayBuffer());
  const preview = body.subarray(0, PREVIEW_BYTES);
  const text = preview.toString("utf8");
  const binary = /[\u0000-\u0008\u000e-\u001f]/.test(text);
  return {
    body,
    recorded: {
      status: res.status,
      headers: [...res.headers.entries()],
      bodyPreview: binary ? preview.toString("base64") : text,
      bodyEncoding: binary ? "base64" : "utf8",
      durationMs: performance.now() - started,
      source,
    },
  };
}

/** Sends a request (forward or replay) and records the result. Never throws for HTTP errors. */
export async function deliver(
  fetchImpl: typeof fetch,
  target: string,
  method: string,
  headers: Array<[string, string]>,
  body: Buffer,
  extraHeaders: Record<string, string>,
): Promise<{ recorded: RecordedResponse; body?: Buffer }> {
  const started = performance.now();
  const h = new Headers();
  for (const [k, v] of headers) if (!HOP_BY_HOP.has(k.toLowerCase())) h.append(k, v);
  for (const [k, v] of Object.entries(extraHeaders)) h.set(k, v);
  try {
    const res = await fetchImpl(target, {
      method,
      headers: h,
      body: method === "GET" || method === "HEAD" ? undefined : body,
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    return toRecorded(res, started, "forward");
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    return {
      recorded: {
        status: 502,
        headers: [],
        durationMs: performance.now() - started,
        source: "error",
        error: `${(err as Error).message}${cause ? ` (${cause})` : ""}`,
      },
    };
  }
}

export function createCaptureHandler(deps: CaptureDeps) {
  const { config, store } = deps;

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = req.url ?? "/";
    const path = url.split("?")[0]!;
    const endpoint = matchEndpoint(config.endpoints, path);
    if (!endpoint) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: "No WebhookLab endpoint matches this path.",
          endpoints: config.endpoints.map((e) => e.path),
        }),
      );
      return;
    }

    const { body, truncated, size } = await readBody(req, config.maxBodyBytes);
    const headers = headerPairs(req);
    const record: CapturedRequest = {
      id: newEventId(),
      endpoint: endpoint.name,
      method: (req.method ?? "GET").toUpperCase(),
      url,
      path,
      headers,
      body: body.toString("base64"),
      bodySize: size,
      bodyTruncated: truncated,
      contentType: req.headers["content-type"],
      receivedAt: new Date().toISOString(),
      remoteAddress: req.socket.remoteAddress,
      kind: "captured",
    };

    const respond = (
      status: number,
      h: Array<[string, string]> | Record<string, string>,
      payload: Buffer | string,
    ) => {
      if (!res.headersSent) {
        const pairs = Array.isArray(h)
          ? h.filter(
              ([k]) => !HOP_BY_HOP.has(k.toLowerCase()) && k.toLowerCase() !== "content-encoding",
            )
          : Object.entries(h);
        res.writeHead(status, [...pairs.flat(), "x-webhooklab-event-id", record.id]);
      }
      res.end(payload);
    };

    const started = performance.now();
    if (truncated) {
      record.response = {
        status: 413,
        headers: [],
        durationMs: 0,
        source: "error",
        error: `Body exceeded ${config.maxBodyBytes} bytes`,
      };
      store.save(record);
      deps.onEvent?.(record);
      return respond(
        413,
        { "content-type": "application/json" },
        JSON.stringify({ error: "Payload too large" }),
      );
    }

    if (endpoint.signature) {
      const secret = deps.env[endpoint.signature.secretEnv];
      record.signature = secret
        ? {
            provider: endpoint.signature.provider as Provider,
            ...verify(endpoint.signature.provider as Provider, {
              headers,
              body,
              secret,
              toleranceSeconds: endpoint.signature.toleranceSeconds,
            }),
          }
        : {
            provider: endpoint.signature.provider as Provider,
            valid: false,
            reason: `${endpoint.signature.secretEnv} is not set`,
          };
      if (endpoint.signature.enforce && !record.signature.valid) {
        record.response = {
          status: 401,
          headers: [],
          durationMs: performance.now() - started,
          source: "simulated-error",
          error: `signature rejected: ${record.signature.reason}`,
        };
        store.save(record);
        deps.onEvent?.(record);
        return respond(
          401,
          { "content-type": "application/json" },
          JSON.stringify({ error: "Invalid signature" }),
        );
      }
    }

    if (endpoint.delayMs > 0) await sleep(endpoint.delayMs);

    if (endpoint.simulateFailure && deps.random() < endpoint.simulateFailure.rate) {
      const status = endpoint.simulateFailure.status;
      record.response = {
        status,
        headers: [["content-type", "application/json"]],
        bodyPreview: '{"error":"simulated failure"}',
        bodyEncoding: "utf8",
        durationMs: performance.now() - started,
        source: "simulated-error",
      };
      store.save(record);
      deps.onEvent?.(record);
      return respond(
        status,
        { "content-type": "application/json" },
        '{"error":"simulated failure"}',
      );
    }

    if (endpoint.forward) {
      const suffix = path.slice(endpoint.path.replace(/\/+$/, "").length);
      const query = url.includes("?") ? url.slice(url.indexOf("?")) : "";
      const target = `${endpoint.forward.replace(/\/+$/, "")}${suffix}${query}`;
      const out = await deliver(deps.fetch, target, record.method, headers, body, {
        "x-forwarded-for": req.socket.remoteAddress ?? "",
        "x-webhooklab-event-id": record.id,
      });
      record.response = out.recorded;
      store.save(record);
      deps.onEvent?.(record);
      if (out.body) return respond(out.recorded.status, out.recorded.headers, out.body);
      return respond(
        502,
        { "content-type": "application/json" },
        JSON.stringify({ error: "Forward target unreachable", detail: out.recorded.error }),
      );
    }

    const mock = endpoint.response;
    record.response = {
      status: mock.status,
      headers: Object.entries(mock.headers),
      bodyPreview: mock.body,
      bodyEncoding: "utf8",
      durationMs: performance.now() - started,
      source: "mock",
    };
    store.save(record);
    deps.onEvent?.(record);
    respond(mock.status, mock.headers, mock.body);
  };
}

export interface ReplayOptions {
  /** Target URL. Defaults to the endpoint's forward URL. */
  target?: string;
  /** Re-sign with a fresh timestamp using the endpoint's signature config (for Stripe/Slack/Standard Webhooks tolerance). */
  resign?: boolean;
}

/**
 * Re-sends a stored request with identical method, headers and body bytes, and records the
 * result as a separate `replay` event linked to the original via `replayOf`.
 */
export async function replayRequest(
  deps: CaptureDeps,
  id: string,
  options: ReplayOptions = {},
): Promise<CapturedRequest> {
  const original = deps.store.get(id);
  if (!original)
    throw new OJError("WL_NOT_FOUND", `No request with id ${id}.`, {
      hint: "Run `webhooklab requests` to list captured requests.",
    });
  const endpoint = deps.config.endpoints.find((e) => e.name === original.endpoint);
  const target = options.target ?? endpoint?.forward;
  if (!target) {
    throw new OJError(
      "WL_NO_REPLAY_TARGET",
      `Endpoint "${original.endpoint}" has no forward URL.`,
      { hint: "Pass a target: webhooklab replay <id> --to http://localhost:3000/webhooks" },
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    throw new OJError("WL_INVALID_TARGET", `Invalid replay target "${target}".`);
  }
  if (!/^https?:$/.test(parsed.protocol))
    throw new OJError("WL_INVALID_TARGET", "Replay targets must use http or https.");

  const body = bodyBuffer(original);
  let headers = original.headers;
  if (options.resign) {
    const sig = endpoint?.signature;
    const secret = sig ? deps.env[sig.secretEnv] : undefined;
    if (!sig || !secret)
      throw new OJError(
        "WL_RESIGN_UNAVAILABLE",
        "Re-signing needs a signature provider and secret configured for this endpoint.",
      );
    const fresh = sign(sig.provider as Provider, { body, secret });
    const names = new Set(Object.keys(fresh));
    headers = [...headers.filter(([k]) => !names.has(k.toLowerCase())), ...Object.entries(fresh)];
  }
  const out = await deliver(deps.fetch, target, original.method, headers, body, {
    "x-webhooklab-replay-of": original.id,
  });
  const replay: CapturedRequest = {
    ...original,
    id: newEventId(),
    headers: [...headers, ["x-webhooklab-replay-of", original.id]],
    receivedAt: new Date().toISOString(),
    remoteAddress: undefined,
    kind: "replay",
    replayOf: original.id,
    replayTarget: target,
    response: out.recorded,
    signature: undefined,
  };
  deps.store.save(replay);
  deps.onEvent?.(replay);
  return replay;
}
