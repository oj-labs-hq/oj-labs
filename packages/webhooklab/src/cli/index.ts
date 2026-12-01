import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Command, InvalidArgumentError, Option } from "commander";
import {
  ExitCode,
  OJError,
  colors,
  errorMessage,
  formatBytes,
  formatDuration,
  table,
  truncate,
} from "@oj-labs/shared";
import pkg from "../../package.json";
import {
  CONFIG_FILE,
  loadConfig,
  parseConfig,
  type ConfigInput,
  type WebhookLabConfig,
} from "../core/config.js";
import { isEventId } from "../core/store.js";
import { bodyText, compareRequests, toCurl, toFixture, toHttpFile } from "../core/tools.js";
import type { CapturedRequest, RequestSummary } from "../core/types.js";
import { createStore, startWebhookLab } from "../server/index.js";
import { replayRequest } from "../server/capture.js";
import { PROVIDERS, sign, type Provider } from "../signatures.js";

const program = new Command();
program
  .name("webhooklab")
  .description("Capture, inspect, forward, replay and sign webhooks locally.")
  .version(pkg.version, "-v, --version")
  .option("-c, --config <file>", `config file (default: ${CONFIG_FILE})`)
  .option("--no-color", "disable coloured output")
  .showHelpAfterError("(run with --help for usage)")
  .addHelpText(
    "after",
    `
Everything stays on your machine: no account, no cloud relay. Captured requests are stored in
.webhooklab/ (configurable) and pruned according to the retention policy.`,
  );

const opts = () => program.opts<{ config?: string; color?: boolean }>();
const c = () => colors(opts().color === false ? false : undefined);
const cwd = () => process.cwd();
const config = (): WebhookLabConfig => loadConfig(cwd(), opts().config).config;

function intArg(min: number, max: number) {
  return (v: string) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max)
      throw new InvalidArgumentError(`Expected an integer between ${min} and ${max}.`);
    return n;
  };
}

const statusColor = (s: number | undefined) => {
  const col = c();
  if (s === undefined) return col.dim("—");
  return s < 300
    ? col.green(String(s))
    : s < 400
      ? col.cyan(String(s))
      : s < 500
        ? col.yellow(String(s))
        : col.red(String(s));
};

function line(req: CapturedRequest | RequestSummary): string {
  const col = c();
  const time = new Date(req.receivedAt).toLocaleTimeString();
  // Summaries carry `preview`; full records carry `response`.
  const status = "preview" in req ? req.status : req.response?.status;
  const duration = "preview" in req ? req.durationMs : req.response?.durationMs;
  const preview = "preview" in req ? req.preview : bodyText(req).text.replace(/\s+/g, " ");
  const tag = req.kind === "replay" ? col.magenta(" replay") : "";
  return `${col.dim(time)}  ${col.bold(req.method.padEnd(6))} ${req.path}  ${statusColor(status)}  ${col.dim(duration !== undefined ? formatDuration(duration) : "")}${tag}  ${col.dim(req.id)}\n           ${col.dim(truncate(preview, 96))}`;
}

program
  .command("init")
  .description(`create ${CONFIG_FILE}`)
  .option("--forward <url>", "forward captured requests to your app")
  .addOption(
    new Option("--provider <provider>", "verify signatures for this provider").choices(PROVIDERS),
  )
  .option("-f, --force", "overwrite an existing config")
  .action((o: { forward?: string; provider?: Provider; force?: boolean }) => {
    const path = join(cwd(), CONFIG_FILE);
    if (existsSync(path) && !o.force)
      throw new OJError("WL_CONFIG_EXISTS", `${CONFIG_FILE} already exists.`, {
        hint: "Use --force to overwrite it.",
      });
    const input: ConfigInput = {
      port: 8787,
      endpoints: [
        {
          name: "default",
          path: "/webhooks",
          ...(o.forward ? { forward: o.forward } : {}),
          ...(o.provider
            ? { signature: { provider: o.provider, secretEnv: "WEBHOOK_SECRET" } }
            : {}),
        },
      ],
      retention: { maxRequests: 1000, maxAgeHours: 72 },
    };
    parseConfig(input);
    writeFileSync(path, `${JSON.stringify(input, null, 2)}\n`);
    process.stdout.write(`${c().green("✔")} Created ${CONFIG_FILE}\n`);
    if (
      !existsSync(join(cwd(), ".gitignore")) ||
      !readFileSync(join(cwd(), ".gitignore"), "utf8").includes(".webhooklab")
    ) {
      process.stdout.write(
        c().dim("  Add .webhooklab/ to .gitignore: it contains captured payloads.\n"),
      );
    }
    process.stdout.write(`Next: ${c().bold("npx @oj-labs/webhooklab listen")}\n`);
  });

program
  .command("listen")
  .description("start the local webhook endpoint (and the dashboard)")
  .option("-p, --port <port>", "capture port", intArg(0, 65535))
  .option("--host <host>", "capture bind address (default 127.0.0.1)")
  .option("--path <path>", "endpoint path (default /webhooks)")
  .option("-f, --forward <url>", "forward each request to this URL and relay its response")
  .option("--status <code>", "mock response status", intArg(100, 599))
  .option("--delay <ms>", "add latency before responding", intArg(0, 120_000))
  .option("--fail-rate <rate>", "simulate failures for a fraction (0-1) of requests", (v) => {
    const n = Number(v);
    if (!(n >= 0 && n <= 1)) throw new InvalidArgumentError("Expected a number between 0 and 1.");
    return n;
  })
  .addOption(
    new Option("--verify <provider>", "verify signatures (secret from --secret-env)").choices(
      PROVIDERS,
    ),
  )
  .option(
    "--secret-env <name>",
    "environment variable holding the signing secret",
    "WEBHOOK_SECRET",
  )
  .option("--no-dashboard", "do not start the dashboard")
  .option("--dashboard-port <port>", "dashboard port", intArg(0, 65535))
  .option("--no-persist", "keep requests in memory only")
  .option("--json", "print one JSON line per request (for piping)")
  .action(async (o: ListenOpts) => {
    const base = config();
    const first = { ...base.endpoints[0]! };
    if (o.path) first.path = o.path;
    if (o.forward) first.forward = o.forward;
    if (o.status) first.response = { ...first.response, status: o.status };
    if (o.delay !== undefined) first.delayMs = o.delay;
    if (o.failRate !== undefined) first.simulateFailure = { rate: o.failRate, status: 500 };
    if (o.verify) first.signature = { provider: o.verify, secretEnv: o.secretEnv, enforce: false };
    const cfg = parseConfig({
      ...base,
      port: o.port ?? base.port,
      host: o.host ?? base.host,
      endpoints: [first, ...base.endpoints.slice(1)],
      dashboard: {
        ...base.dashboard,
        enabled: o.dashboard !== false && base.dashboard.enabled,
        port: o.dashboardPort ?? base.dashboard.port,
      },
      storage: { ...base.storage, persist: o.persist !== false && base.storage.persist },
    });
    const col = c();
    const lab = await startWebhookLab({
      config: cfg,
      cwd: cwd(),
      onEvent: (req) =>
        process.stdout.write(o.json ? `${JSON.stringify(toFixture(req))}\n` : `${line(req)}\n`),
    });
    if (!o.json) {
      process.stdout.write(`${col.bold("WebhookLab")}\n\nLocal endpoint is ready.\n\n`);
      process.stdout.write(`Listening on:\n  ${col.cyan(lab.captureUrl!)}\n`);
      for (const e of cfg.endpoints.slice(1))
        process.stdout.write(
          `  ${col.cyan(lab.captureUrl!.replace(cfg.endpoints[0]!.path, e.path))} ${col.dim(`(${e.name})`)}\n`,
        );
      if (first.forward) process.stdout.write(`\nForwarding to:\n  ${col.cyan(first.forward)}\n`);
      if (lab.dashboardLoginUrl)
        process.stdout.write(
          `\nDashboard:\n  ${col.cyan(lab.dashboardLoginUrl)}\n  ${col.dim("(the link contains an access token; do not share it)")}\n`,
        );
      if (cfg.host !== "127.0.0.1" && cfg.host !== "localhost")
        process.stdout.write(
          `\n${col.yellow("▲")} Capture endpoint is bound to ${cfg.host} and reachable from your network.\n`,
        );
      if (first.signature && !process.env[first.signature.secretEnv])
        process.stdout.write(
          `\n${col.yellow("▲")} ${first.signature.secretEnv} is not set; signatures will be reported invalid.\n`,
        );
      process.stdout.write(`\n${col.dim("Waiting for webhook events... (Ctrl+C to stop)")}\n\n`);
    }
    const shutdown = async () => {
      await lab.close();
      process.exit(0);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });

interface ListenOpts {
  port?: number;
  host?: string;
  path?: string;
  forward?: string;
  status?: number;
  delay?: number;
  failRate?: number;
  verify?: Provider;
  secretEnv: string;
  dashboard?: boolean;
  dashboardPort?: number;
  persist?: boolean;
  json?: boolean;
}

const storeFromConfig = () => {
  const cfg = config();
  if (!cfg.storage.persist)
    throw new OJError(
      "WL_NO_STORAGE",
      "Persistence is disabled in the config, so there is no request history to read.",
    );
  return { cfg, store: createStore(cfg, cwd()) };
};

function getRequest(id: string): CapturedRequest {
  const { store } = storeFromConfig();
  if (!isEventId(id)) {
    // Allow unambiguous suffixes, like git short hashes.
    const matches = store.list({ limit: 500 }).items.filter((s) => s.id.endsWith(id));
    if (matches.length === 1) return store.get(matches[0]!.id)!;
    throw new OJError(
      "WL_NOT_FOUND",
      matches.length > 1
        ? `"${id}" matches ${matches.length} requests; use more characters.`
        : `No request with id ${id}.`,
    );
  }
  const req = store.get(id);
  if (!req)
    throw new OJError("WL_NOT_FOUND", `No request with id ${id}.`, {
      hint: "Run `webhooklab requests` to list captured requests.",
    });
  return req;
}

program
  .command("requests")
  .description("list captured requests, newest first")
  .option("-n, --limit <n>", "number of requests", intArg(1, 500), 20)
  .option("-m, --method <method>", "filter by method")
  .option("-s, --status <status>", "filter by status or class (e.g. 500, 4xx)")
  .option("-e, --endpoint <name>", "filter by endpoint")
  .option("--search <text>", "search path, headers and body")
  .option("--replays", "only show replays")
  .option("--json", "machine-readable output")
  .action(
    (o: {
      limit: number;
      method?: string;
      status?: string;
      endpoint?: string;
      search?: string;
      replays?: boolean;
      json?: boolean;
    }) => {
      const { store } = storeFromConfig();
      const result = store.list({
        limit: o.limit,
        method: o.method,
        status: o.status,
        endpoint: o.endpoint,
        search: o.search,
        kind: o.replays ? "replay" : undefined,
      });
      if (o.json) return void process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (result.items.length === 0)
        return void process.stdout.write(`${c().dim("No requests captured yet.")}\n`);
      for (const s of result.items) process.stdout.write(`${line(s)}\n`);
      process.stdout.write(c().dim(`\nShowing ${result.items.length} of ${result.total}.\n`));
    },
  );

program
  .command("inspect")
  .description("show a captured request in full")
  .argument("<id>", "event id (or a unique suffix)")
  .option("--raw", "print only the raw body")
  .option("--json", "machine-readable output")
  .action((id: string, o: { raw?: boolean; json?: boolean }) => {
    const req = getRequest(id);
    const { text, binary } = bodyText(req);
    if (o.raw) return void process.stdout.write(binary ? Buffer.from(text, "base64") : text);
    if (o.json) return void process.stdout.write(`${JSON.stringify(req, null, 2)}\n`);
    const col = c();
    process.stdout.write(
      `${col.bold(`${req.method} ${req.url}`)}  ${statusColor(req.response?.status)}${req.kind === "replay" ? col.magenta(`  replay of ${req.replayOf} → ${req.replayTarget}`) : ""}\n`,
    );
    process.stdout.write(
      col.dim(
        `${req.id} · ${req.endpoint} · ${req.receivedAt} · ${formatBytes(req.bodySize)}${req.response ? ` · ${formatDuration(req.response.durationMs)}` : ""}\n\n`,
      ),
    );
    process.stdout.write(
      `${col.bold("Headers")}\n${table(req.headers.map(([k, v]) => [col.cyan(k), v]))}\n\n`,
    );
    if (req.signature)
      process.stdout.write(
        `${col.bold("Signature")} ${req.signature.provider}: ${req.signature.valid ? col.green("valid") : col.red(`invalid (${req.signature.reason})`)}\n\n`,
      );
    let pretty = text;
    if (!binary) {
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // not JSON: show as-is
      }
    }
    process.stdout.write(
      `${col.bold("Body")}${binary ? col.dim(" (binary, base64)") : ""}${req.bodyTruncated ? col.yellow(" (truncated)") : ""}\n${pretty}\n`,
    );
    if (req.response) {
      process.stdout.write(
        `\n${col.bold("Response")} ${statusColor(req.response.status)} ${col.dim(`(${req.response.source})`)}\n`,
      );
      if (req.response.error) process.stdout.write(`${col.red(req.response.error)}\n`);
      if (req.response.bodyPreview)
        process.stdout.write(`${truncate(req.response.bodyPreview, 2000)}\n`);
    }
  });

program
  .command("replay")
  .description("re-send a captured request with identical headers and body")
  .argument("<id>", "event id (or a unique suffix)")
  .option("--to <url>", "target URL (default: the endpoint's forward URL)")
  .option("--resign", "re-sign with a fresh timestamp using the endpoint's signature secret")
  .action(async (id: string, o: { to?: string; resign?: boolean }) => {
    const { cfg, store } = storeFromConfig();
    const original = getRequest(id);
    const replay = await replayRequest(
      { config: cfg, store, env: process.env, fetch, random: Math.random },
      original.id,
      { target: o.to, resign: o.resign },
    );
    const col = c();
    process.stdout.write(
      `${col.magenta("↻")} Replayed ${original.id} → ${replay.replayTarget}\n  ${statusColor(replay.response?.status)} ${col.dim(formatDuration(replay.response?.durationMs ?? 0))}  ${col.dim(`recorded as ${replay.id}`)}\n`,
    );
    if (replay.response?.error) process.stdout.write(`  ${col.red(replay.response.error)}\n`);
    process.exitCode =
      replay.response && replay.response.status < 400 ? ExitCode.Success : ExitCode.Findings;
  });

program
  .command("export")
  .description("export a request as a test fixture, curl command or .http file")
  .argument("<id>", "event id (or a unique suffix)")
  .addOption(
    new Option("-f, --format <format>", "output format")
      .choices(["json", "curl", "http"])
      .default("json"),
  )
  .option("--target <url>", "URL used in curl/http output")
  .option("-o, --output <file>", "write to a file")
  .action(
    (id: string, o: { format: "json" | "curl" | "http"; target?: string; output?: string }) => {
      const { cfg } = storeFromConfig();
      const req = getRequest(id);
      const target =
        o.target ??
        cfg.endpoints.find((e) => e.name === req.endpoint)?.forward ??
        `http://localhost:${cfg.port}${req.url}`;
      const out =
        o.format === "curl"
          ? toCurl(req, target)
          : o.format === "http"
            ? toHttpFile(req, target)
            : JSON.stringify(toFixture(req), null, 2);
      if (o.output) {
        writeFileSync(resolve(cwd(), o.output), `${out}\n`);
        process.stderr.write(`Exported ${req.id} to ${o.output}\n`);
      } else process.stdout.write(`${out}\n`);
    },
  );

program
  .command("diff")
  .description("compare two requests (headers and JSON body)")
  .argument("<a>", "first event id")
  .argument("<b>", "second event id")
  .option("--json", "machine-readable output")
  .action((a: string, b: string, o: { json?: boolean }) => {
    const result = compareRequests(getRequest(a), getRequest(b));
    if (o.json) return void process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    const col = c();
    if (result.method)
      process.stdout.write(`method  ${col.red(result.method.a)} → ${col.green(result.method.b)}\n`);
    if (result.path)
      process.stdout.write(`path    ${col.red(result.path.a)} → ${col.green(result.path.b)}\n`);
    for (const h of result.headers)
      process.stdout.write(
        `header  ${col.cyan(h.name)}: ${col.red(h.a ?? "∅")} → ${col.green(h.b ?? "∅")}\n`,
      );
    if (result.body.type === "json") {
      for (const ch of result.body.changes) {
        const fmt = (v: unknown) => truncate(JSON.stringify(v) ?? "undefined", 60);
        process.stdout.write(
          `body    ${ch.path}  ${ch.kind === "added" ? col.green(`+ ${fmt(ch.after)}`) : ch.kind === "removed" ? col.red(`- ${fmt(ch.before)}`) : `${col.red(fmt(ch.before))} → ${col.green(fmt(ch.after))}`}\n`,
        );
      }
    } else if (!result.body.equal) process.stdout.write("body    (text bodies differ)\n");
    const same =
      !result.method &&
      !result.path &&
      result.headers.length === 0 &&
      (result.body.type === "json" ? result.body.changes.length === 0 : result.body.equal);
    if (same) process.stdout.write(`${col.green("✔")} Requests are equivalent.\n`);
  });

program
  .command("sign")
  .description("generate provider signature headers for a payload (for testing your handler)")
  .argument("<provider>", `one of: ${PROVIDERS.join(", ")}`)
  .option("-d, --data <json>", "payload string")
  .option("--file <path>", "read payload from a file")
  .option("--secret-env <name>", "environment variable holding the secret", "WEBHOOK_SECRET")
  .option("--send <url>", "also POST the signed payload to this URL")
  .action(
    async (
      provider: string,
      o: { data?: string; file?: string; secretEnv: string; send?: string },
    ) => {
      if (!PROVIDERS.includes(provider as Provider))
        throw new OJError("WL_UNKNOWN_PROVIDER", `Unknown provider "${provider}".`, {
          hint: `Use one of: ${PROVIDERS.join(", ")}`,
        });
      const secret = process.env[o.secretEnv];
      // Secrets are read from the environment so they never appear in shell history.
      if (!secret)
        throw new OJError("WL_SECRET_MISSING", `Environment variable ${o.secretEnv} is not set.`);
      const body = o.file ? readFileSync(resolve(cwd(), o.file)) : Buffer.from(o.data ?? "{}");
      const headers = sign(provider as Provider, { body, secret });
      if (!o.send) {
        for (const [k, v] of Object.entries(headers)) process.stdout.write(`${k}: ${v}\n`);
        return;
      }
      const res = await fetch(o.send, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
      });
      process.stdout.write(`${statusColor(res.status)} ${o.send}\n`);
      process.exitCode = res.ok ? ExitCode.Success : ExitCode.Findings;
    },
  );

program
  .command("dashboard")
  .description("open the dashboard for stored requests without capturing")
  .option("--port <port>", "dashboard port", intArg(0, 65535))
  .action(async (o: { port?: number }) => {
    const base = config();
    const cfg = parseConfig({
      ...base,
      dashboard: { ...base.dashboard, enabled: true, port: o.port ?? base.dashboard.port },
    });
    const store = createStore(cfg, cwd());
    const lab = await startWebhookLab({ config: cfg, cwd: cwd(), store, captureEnabled: false });
    // Another process may be capturing into the same directory: pick up its new files.
    const timer = setInterval(() => {
      for (const s of store.refresh()) store.events.emit("saved", s);
    }, 1500);
    process.stdout.write(
      `${c().bold("WebhookLab dashboard")}\n  ${c().cyan(lab.dashboardLoginUrl!)}\n  ${c().dim("(the link contains an access token; do not share it)")}\n`,
    );
    process.once("SIGINT", async () => {
      clearInterval(timer);
      await lab.close();
      process.exit(0);
    });
  });

program
  .command("clear")
  .description("delete all stored requests")
  .option("-y, --yes", "confirm deletion")
  .action((o: { yes?: boolean }) => {
    if (!o.yes)
      throw new OJError("WL_CONFIRM_REQUIRED", "This permanently deletes every stored request.", {
        hint: "Re-run with --yes to confirm.",
      });
    const { store } = storeFromConfig();
    process.stdout.write(`Deleted ${store.clear()} request(s).\n`);
  });

program.exitOverride((err) => {
  if (err.code === "commander.helpDisplayed" || err.code === "commander.version") process.exit(0);
  throw err;
});

program.parseAsync(process.argv).catch((err: unknown) => {
  const col = c();
  if (err instanceof OJError) {
    process.stderr.write(`${col.red("✖")} ${err.message} ${col.dim(`[${err.code}]`)}\n`);
    if (err.hint) process.stderr.write(`  ${col.dim(err.hint)}\n`);
    process.exitCode =
      err.code === "WL_NOT_FOUND" ||
      err.code.includes("CONFIG") ||
      err.code.includes("CONFIRM") ||
      err.code.includes("UNKNOWN") ||
      err.code.includes("MISSING") ||
      err.code.includes("INVALID")
        ? ExitCode.Usage
        : ExitCode.Internal;
  } else if ((err as NodeJS.ErrnoException)?.code === "EADDRINUSE") {
    process.stderr.write(
      `${col.red("✖")} Port already in use. Choose another with --port or --dashboard-port.\n`,
    );
    process.exitCode = ExitCode.Usage;
  } else if (String((err as { code?: string })?.code ?? "").startsWith("commander.")) {
    process.exitCode = ExitCode.Usage;
  } else {
    process.stderr.write(`${col.red("✖")} Unexpected error: ${errorMessage(err)}\n`);
    process.exitCode = ExitCode.Internal;
  }
});
