import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isAbsolute, join } from "node:path";
import pkg from "../../package.json";
import type { WebhookLabConfig } from "../core/config.js";
import { FileRequestStore, MemoryRequestStore, type RequestStore } from "../core/store.js";
import type { CapturedRequest } from "../core/types.js";
import {
  createCaptureHandler,
  replayRequest,
  type CaptureDeps,
  type ReplayOptions,
} from "./capture.js";
import { attachLiveUpdates, createDashboardHandler, generateToken } from "./dashboard.js";

export interface StartOptions {
  config: WebhookLabConfig;
  cwd?: string;
  store?: RequestStore;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  random?: () => number;
  /** Run only the dashboard against an existing store (no capture listener). */
  captureEnabled?: boolean;
  onEvent?: (req: CapturedRequest) => void;
}

export interface WebhookLab {
  captureUrl?: string;
  dashboardUrl?: string;
  /** Dashboard URL including the one-time login token. Treat it like a password. */
  dashboardLoginUrl?: string;
  token: string;
  store: RequestStore;
  replay(id: string, options?: ReplayOptions): Promise<CapturedRequest>;
  close(): Promise<void>;
}

function listen(server: Server, port: number, host: string): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve(server.address() as AddressInfo);
    });
  });
}

const displayHost = (host: string) =>
  host === "127.0.0.1" || host === "0.0.0.0" || host === "::" || host === "::1"
    ? "localhost"
    : host;

export function createStore(config: WebhookLabConfig, cwd: string): RequestStore {
  if (!config.storage.persist) return new MemoryRequestStore(config.retention);
  const dir = isAbsolute(config.storage.dir) ? config.storage.dir : join(cwd, config.storage.dir);
  return new FileRequestStore(dir, config.retention);
}

/** Starts the capture endpoint and (optionally) the dashboard. */
export async function startWebhookLab(options: StartOptions): Promise<WebhookLab> {
  const { config } = options;
  const env = options.env ?? process.env;
  const store = options.store ?? createStore(config, options.cwd ?? process.cwd());
  const token = (config.dashboard.tokenEnv && env[config.dashboard.tokenEnv]) || generateToken();
  const deps: CaptureDeps = {
    config,
    store,
    env,
    fetch: options.fetch ?? fetch,
    random: options.random ?? Math.random,
    onEvent: options.onEvent,
  };
  const servers: Server[] = [];

  let captureUrl: string | undefined;
  if (options.captureEnabled !== false) {
    const handler = createCaptureHandler(deps);
    const capture = createServer((req, res) => {
      handler(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    // Webhook senders retry on slow responses; generous timeouts avoid cutting off delayed mocks.
    capture.requestTimeout = 150_000;
    const addr = await listen(capture, config.port, config.host);
    servers.push(capture);
    captureUrl = `http://${displayHost(config.host)}:${addr.port}${config.endpoints[0]!.path}`;
  }

  let dashboardUrl: string | undefined;
  let dashboardLoginUrl: string | undefined;
  if (config.dashboard.enabled) {
    let port = config.dashboard.port;
    const allowed = new Set<string>();
    const dash = createServer();
    const dashDeps = {
      ...deps,
      token,
      captureUrl: captureUrl ?? "",
      version: pkg.version,
      allowedHosts: () => [...allowed],
    };
    const handler = createDashboardHandler(dashDeps);
    dash.on("request", (req, res) => void handler(req, res));
    attachLiveUpdates(dash, dashDeps);
    const addr = await listen(dash, port, config.dashboard.host);
    port = addr.port;
    for (const h of ["localhost", "127.0.0.1", "[::1]", config.dashboard.host])
      allowed.add(`${h}:${port}`.toLowerCase());
    servers.push(dash);
    dashboardUrl = `http://${displayHost(config.dashboard.host)}:${port}/`;
    dashboardLoginUrl = `${dashboardUrl}?token=${encodeURIComponent(token)}`;
  }

  return {
    captureUrl,
    dashboardUrl,
    dashboardLoginUrl,
    token,
    store,
    replay: (id, opts) => replayRequest(deps, id, opts),
    close: async () => {
      await Promise.all(
        servers.map(
          (s) =>
            new Promise<void>((resolve) => {
              s.close(() => resolve());
              s.closeAllConnections?.();
            }),
        ),
      );
    },
  };
}
