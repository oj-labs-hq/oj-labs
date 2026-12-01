import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { isOJError } from "@oj-labs/shared";
import type { JobState } from "../core/types.js";
import type { QueueLensService } from "./service.js";

export type Role = "viewer" | "admin";

export interface HttpOptions {
  service: QueueLensService;
  port: number;
  host: string;
  adminToken: string;
  viewerToken?: string;
  version: string;
  /** Extra Host header values accepted (e.g. the public hostname behind a proxy). */
  allowedHosts?: string[];
  /** Label shown in the UI for demo mode. */
  mode?: "demo" | "live";
  payloads: string;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};
const SECURITY = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'self'; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export const generateToken = () => randomBytes(24).toString("base64url");

const eq = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

function dashboardDir(): string | undefined {
  for (const u of [
    new URL("./dashboard/", import.meta.url),
    new URL("../../dist/dashboard/", import.meta.url),
  ]) {
    const p = fileURLToPath(u);
    if (existsSync(join(p, "index.html"))) return p;
  }
  return undefined;
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

export function roleFor(
  req: IncomingMessage,
  opts: Pick<HttpOptions, "adminToken" | "viewerToken">,
): Role | undefined {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1];
  const cookie = /(?:^|;\s*)ql_token=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  const token = bearer ?? (cookie ? decodeURIComponent(cookie) : undefined);
  if (!token) return undefined;
  if (eq(token, opts.adminToken)) return "admin";
  if (opts.viewerToken && eq(token, opts.viewerToken)) return "viewer";
  return undefined;
}

export interface RunningServer {
  url: string;
  server: Server;
  close(): Promise<void>;
}

export async function startHttp(opts: HttpOptions): Promise<RunningServer> {
  const { service } = opts;
  const dir = dashboardDir();
  const allowed = new Set<string>(opts.allowedHosts?.map((h) => h.toLowerCase()));
  const hostOk = (req: IncomingMessage) => allowed.has((req.headers.host ?? "").toLowerCase());
  const originOk = (req: IncomingMessage) => {
    if (!req.headers.origin) return true;
    try {
      return allowed.has(new URL(req.headers.origin).host.toLowerCase());
    } catch {
      return false;
    }
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://queuelens.local");
    const method = req.method ?? "GET";
    // Unauthenticated liveness endpoint for Docker/Kubernetes health checks. Reveals nothing sensitive.
    if (url.pathname === "/healthz") {
      const status = service.status();
      const ok = status.every((a) => a.connected);
      return send(res, ok ? 200 : 503, {
        ok,
        apps: status.map((a) => ({ name: a.name, connected: a.connected })),
      });
    }
    if (!hostOk(req)) return send(res, 421, { error: "Host not allowed" });

    if (url.pathname === "/" && url.searchParams.has("token")) {
      const token = url.searchParams.get("token") ?? "";
      const role = roleFor(
        { headers: { authorization: `Bearer ${token}` } } as IncomingMessage,
        opts,
      );
      if (!role) return send(res, 401, { error: "Invalid token" });
      res.writeHead(302, {
        location: "/",
        "set-cookie": `ql_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`,
        ...SECURITY,
      });
      return void res.end();
    }

    const role = roleFor(req, opts);
    if (!url.pathname.startsWith("/api/")) {
      if (!role && !url.pathname.startsWith("/assets/")) {
        res.writeHead(401, { "content-type": "text/html; charset=utf-8", ...SECURITY });
        return void res.end(
          "<!doctype html><title>QueueLens</title><p>Open QueueLens using the link printed by <code>queuelens start</code> (it contains an access token).</p>",
        );
      }
      if (!dir) {
        res.writeHead(200, { "content-type": MIME[".html"]!, ...SECURITY });
        return void res.end(
          "<!doctype html><title>QueueLens</title><p>Dashboard not built. Run <code>pnpm --filter @oj-labs/queuelens build</code>.</p>",
        );
      }
      const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
      const abs = normalize(join(dir, rel));
      const inside = abs.startsWith(normalize(dir).replace(/[\\/]$/, "") + sep);
      const file =
        inside && existsSync(abs) && statSync(abs).isFile() ? abs : join(dir, "index.html");
      res.writeHead(200, {
        "content-type": MIME[extname(file)] ?? "application/octet-stream",
        ...SECURITY,
      });
      return void res.end(readFileSync(file));
    }

    if (!role) return send(res, 401, { error: "Unauthorized" });
    const mutating = method !== "GET";
    if (mutating) {
      if (!originOk(req) || req.headers["x-queuelens"] !== "1")
        return send(res, 403, { error: "Cross-site request blocked" });
      if (role !== "admin")
        return send(res, 403, { error: "Admin token required for this operation." });
    }

    const p = url.pathname.split("/").filter(Boolean).slice(1).map(decodeURIComponent); // drop "api"
    const q = url.searchParams;
    try {
      if (p[0] === "session")
        return send(res, 200, {
          role,
          version: opts.version,
          mode: opts.mode ?? "live",
          payloads: opts.payloads,
        });
      if (p[0] === "overview") {
        const status = service.status();
        const metrics = await service.metricsFor(undefined, undefined, 60);
        return send(res, 200, { apps: status, alerts: service.alertStates(), metrics });
      }
      if (p[0] === "metrics") {
        const range = Math.min(Math.max(Number(q.get("range") ?? 60), 5), 60 * 24 * 90);
        return send(
          res,
          200,
          await service.metricsFor(q.get("app") ?? undefined, q.get("queue") ?? undefined, range),
        );
      }
      if (p[0] === "alerts") return send(res, 200, service.alertStates());
      if (p[0] === "workers" && p[1]) return send(res, 200, await service.workers(p[1]));
      if (p[0] === "queues" && p[1] && p[2]) {
        const [, app, queue, action] = p as [string, string, string, string | undefined];
        if (!action && !mutating) return send(res, 200, await service.queue(app, queue));
        if (action === "jobs" && !mutating) {
          return send(
            res,
            200,
            await service.jobs(
              app,
              queue,
              (q.get("state") ?? "waiting") as JobState,
              Number(q.get("start") ?? 0),
              Number(q.get("limit") ?? 50),
              q.get("search") ?? undefined,
            ),
          );
        }
        if (mutating && (action === "pause" || action === "resume" || action === "retry-failed")) {
          return send(
            res,
            200,
            await service.queueAction(app, queue, action, Number(q.get("limit") ?? 100)),
          );
        }
      }
      if (p[0] === "jobs" && p[1] && p[2] && p[3]) {
        const [, app, queue, id, action] = p as [
          string,
          string,
          string,
          string,
          string | undefined,
        ];
        if (!action && !mutating) {
          const job = await service.job(app, queue, id);
          return job ? send(res, 200, job) : send(res, 404, { error: "Job not found" });
        }
        if (mutating && (action === "retry" || action === "remove" || action === "promote")) {
          const result = await service.action(app, queue, action, id);
          return send(res, result.ok ? 200 : 409, result);
        }
      }
      return send(res, 404, { error: "Not found" });
    } catch (err) {
      if (isOJError(err)) {
        const status = err.code.endsWith("NOT_FOUND")
          ? 404
          : err.code === "QL_BACKEND_UNAVAILABLE"
            ? 503
            : err.code === "QL_UNSUPPORTED"
              ? 501
              : 400;
        return send(res, status, { error: err.message, code: err.code });
      }
      return send(res, 500, { error: "Internal error" });
    }
  };

  const server = createServer((req, res) => void handler(req, res));
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (
      !req.url?.startsWith("/api/live") ||
      !hostOk(req) ||
      !req.headers.origin ||
      !originOk(req) ||
      !roleFor(req, opts)
    ) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });
  const broadcast = (msg: unknown) => {
    const data = JSON.stringify(msg);
    for (const c of wss.clients as Set<WebSocket>) if (c.readyState === 1) c.send(data);
  };
  const onEvent = (e: unknown) => broadcast({ type: "queue-event", event: e });
  const onPolled = () => broadcast({ type: "polled" });
  const onAlert = (a: unknown) => broadcast({ type: "alert", alert: a });
  service.events.on("queue-event", onEvent);
  service.events.on("polled", onPolled);
  service.events.on("alert", onAlert);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  for (const h of ["localhost", "127.0.0.1", "[::1]", opts.host])
    allowed.add(`${h}:${port}`.toLowerCase());
  const shown = ["0.0.0.0", "127.0.0.1", "::"].includes(opts.host) ? "localhost" : opts.host;
  return {
    url: `http://${shown}:${port}/`,
    server,
    close: async () => {
      service.events.off("queue-event", onEvent);
      service.events.off("polled", onPolled);
      service.events.off("alert", onAlert);
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections?.();
      });
    },
  };
}
