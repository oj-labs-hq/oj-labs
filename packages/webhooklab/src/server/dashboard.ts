import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { OJError, isOJError } from "@oj-labs/shared";
import type { RequestStore } from "../core/store.js";
import { compareRequests, toCurl, toFixture, toHttpFile } from "../core/tools.js";
import { safeEqual } from "../signatures.js";
import { replayRequest, type CaptureDeps } from "./capture.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

/** Locates the built dashboard next to the bundled module (dist/dashboard). */
export function dashboardDir(): string | undefined {
  const candidates = [
    new URL("./dashboard/", import.meta.url),
    new URL("../../dist/dashboard/", import.meta.url),
  ];
  for (const c of candidates) {
    const p = fileURLToPath(c);
    if (existsSync(join(p, "index.html"))) return p;
  }
  return undefined;
}

export interface DashboardDeps extends CaptureDeps {
  token: string;
  captureUrl: string;
  version: string;
  /** host:port values accepted in the Host header (DNS-rebinding protection). */
  allowedHosts: () => string[];
}

export function generateToken(): string {
  return randomBytes(24).toString("base64url");
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function cookieToken(req: IncomingMessage): string | undefined {
  const m = /(?:^|;\s*)wl_token=([^;]+)/.exec(req.headers.cookie ?? "");
  return m ? decodeURIComponent(m[1]!) : undefined;
}

export function isAuthorized(req: IncomingMessage, token: string): boolean {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1];
  const presented = bearer ?? cookieToken(req);
  return presented !== undefined && safeEqual(presented, token);
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new OJError("WL_BAD_REQUEST", "Request body too large.");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    throw new OJError("WL_BAD_REQUEST", "Body must be JSON.");
  }
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'self'; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export function createDashboardHandler(deps: DashboardDeps) {
  const dir = dashboardDir();
  const store: RequestStore = deps.store;

  const hostAllowed = (req: IncomingMessage) =>
    deps.allowedHosts().includes((req.headers.host ?? "").toLowerCase());
  const originAllowed = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return deps.allowedHosts().includes(new URL(origin).host.toLowerCase());
    } catch {
      return false;
    }
  };

  const serveStatic = (res: ServerResponse, urlPath: string) => {
    if (!dir) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
      res.end(
        "<!doctype html><title>WebhookLab</title><p>The dashboard has not been built. Run <code>pnpm --filter @oj-labs/webhooklab build</code>.</p>",
      );
      return;
    }
    const rel = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath.slice(1));
    const abs = normalize(join(dir, rel));
    // Prevent path traversal outside the dashboard directory.
    if (
      !abs.startsWith(normalize(dir).replace(/[\\/]$/, "") + sep) ||
      !existsSync(abs) ||
      !statSync(abs).isFile()
    ) {
      const index = join(dir, "index.html");
      res.writeHead(200, { "content-type": MIME[".html"]!, ...SECURITY_HEADERS });
      res.end(readFileSync(index));
      return;
    }
    res.writeHead(200, {
      "content-type": MIME[extname(abs)] ?? "application/octet-stream",
      "cache-control": rel.startsWith("assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
      ...SECURITY_HEADERS,
    });
    res.end(readFileSync(abs));
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (!hostAllowed(req)) return json(res, 421, { error: "Host not allowed" });
      const url = new URL(req.url ?? "/", "http://dashboard.local");
      const method = req.method ?? "GET";

      // Login: exchange the one-time URL token for an HttpOnly cookie, then drop it from the URL.
      if (url.pathname === "/" && url.searchParams.has("token")) {
        const presented = url.searchParams.get("token") ?? "";
        if (!safeEqual(presented, deps.token)) return json(res, 401, { error: "Invalid token" });
        res.writeHead(302, {
          location: "/",
          "set-cookie": `wl_token=${encodeURIComponent(deps.token)}; HttpOnly; SameSite=Strict; Path=/`,
          ...SECURITY_HEADERS,
        });
        return void res.end();
      }

      if (!url.pathname.startsWith("/api/")) {
        if (!isAuthorized(req, deps.token) && !url.pathname.startsWith("/assets/")) {
          res.writeHead(401, { "content-type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
          return void res.end(
            "<!doctype html><title>WebhookLab</title><p>Open the dashboard using the link printed by <code>webhooklab listen</code> (it contains an access token).</p>",
          );
        }
        return serveStatic(res, url.pathname);
      }

      if (!isAuthorized(req, deps.token)) return json(res, 401, { error: "Unauthorized" });
      if (method !== "GET" && (!originAllowed(req) || req.headers["x-webhooklab"] !== "1")) {
        // A custom header cannot be sent cross-origin without a CORS preflight we never approve.
        return json(res, 403, { error: "Cross-site request blocked" });
      }

      const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]
      const [, resource, id, action] = parts;

      if (resource === "info" && method === "GET") {
        return json(res, 200, {
          version: deps.version,
          captureUrl: deps.captureUrl,
          endpoints: deps.config.endpoints.map((e) => ({
            name: e.name,
            path: e.path,
            forward: e.forward,
            signature: e.signature?.provider,
            delayMs: e.delayMs,
            status: e.response.status,
          })),
          retention: deps.config.retention,
          persist: deps.config.storage.persist,
        });
      }
      if (resource === "endpoints" && method === "GET") return json(res, 200, store.endpoints());
      if (resource === "compare" && method === "GET") {
        const a = store.get(url.searchParams.get("a") ?? "");
        const b = store.get(url.searchParams.get("b") ?? "");
        if (!a || !b) return json(res, 404, { error: "Both requests must exist" });
        return json(res, 200, compareRequests(a, b));
      }
      if (resource === "requests") {
        if (!id) {
          if (method === "GET") {
            const q = url.searchParams;
            return json(
              res,
              200,
              store.list({
                endpoint: q.get("endpoint") ?? undefined,
                method: q.get("method") ?? undefined,
                status: q.get("status") ?? undefined,
                kind: (q.get("kind") as "captured" | "replay" | null) ?? undefined,
                search: q.get("search") ?? undefined,
                limit: q.has("limit") ? Number(q.get("limit")) : undefined,
                before: q.get("before") ?? undefined,
              }),
            );
          }
          if (method === "DELETE") return json(res, 200, { deleted: store.clear() });
        } else {
          const record = store.get(id);
          if (!record) return json(res, 404, { error: "Not found" });
          if (!action && method === "GET") return json(res, 200, record);
          if (!action && method === "DELETE") return json(res, 200, { deleted: store.delete(id) });
          if (action === "replay" && method === "POST") {
            const body = await readJson(req);
            const replay = await replayRequest(deps, id, {
              target: typeof body.target === "string" && body.target ? body.target : undefined,
              resign: body.resign === true,
            });
            return json(res, 200, replay);
          }
          if (action === "export" && method === "GET") {
            const format = url.searchParams.get("format") ?? "json";
            const endpoint = deps.config.endpoints.find((e) => e.name === record.endpoint);
            const target =
              endpoint?.forward ?? `${deps.captureUrl.replace(/\/[^/]*$/, "")}${record.url}`;
            if (format === "curl")
              return void (
                res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }),
                res.end(toCurl(record, target))
              );
            if (format === "http")
              return void (
                res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }),
                res.end(toHttpFile(record, target))
              );
            res.writeHead(200, {
              "content-type": "application/json",
              "content-disposition": `attachment; filename="${record.id}.json"`,
            });
            return void res.end(JSON.stringify(toFixture(record), null, 2));
          }
        }
      }
      return json(res, 404, { error: "Not found" });
    } catch (err) {
      if (isOJError(err))
        return json(res, err.code === "WL_NOT_FOUND" ? 404 : 400, {
          error: err.message,
          code: err.code,
          hint: err.hint,
        });
      return json(res, 500, { error: "Internal error" });
    }
  };
}

/** Pushes store changes to connected dashboards. Authentication happens on upgrade. */
export function attachLiveUpdates(
  server: import("node:http").Server,
  deps: DashboardDeps,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on("upgrade", (req, socket, head) => {
    const okHost = deps.allowedHosts().includes((req.headers.host ?? "").toLowerCase());
    let okOrigin: boolean;
    try {
      okOrigin = req.headers.origin
        ? deps.allowedHosts().includes(new URL(req.headers.origin).host.toLowerCase())
        : false;
    } catch {
      okOrigin = false;
    }
    if (
      !req.url?.startsWith("/api/live") ||
      !okHost ||
      !okOrigin ||
      !isAuthorized(req, deps.token)
    ) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });
  const broadcast = (msg: unknown) => {
    const data = JSON.stringify(msg);
    for (const client of wss.clients as Set<WebSocket>)
      if (client.readyState === 1) client.send(data);
  };
  const store = deps.store;
  store.events.on("saved", (summary) => broadcast({ type: "saved", summary }));
  store.events.on("updated", (summary) => broadcast({ type: "updated", summary }));
  store.events.on("deleted", (id) => broadcast({ type: "deleted", id }));
  store.events.on("cleared", () => broadcast({ type: "cleared" }));
  return wss;
}
