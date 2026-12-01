import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command, InvalidArgumentError, Option } from "commander";
import {
  ExitCode,
  OJError,
  colors,
  errorMessage,
  formatDuration,
  table,
  truncate,
} from "@oj-labs/shared";
import pkg from "../../package.json";
import { QueueLensClient, QueueLensApiError } from "../client.js";
import { CONFIG_FILE, loadConfig, parseConfig, type ConfigInput } from "../core/config.js";
import { JOB_STATES, type JobState } from "../core/types.js";
import { startQueueLens } from "../server/index.js";

const program = new Command();
program
  .name("queuelens")
  .description("Self-hosted observability for background jobs (BullMQ).")
  .version(pkg.version, "-v, --version")
  .option("-c, --config <file>", `config file (default: ${CONFIG_FILE})`)
  .option("--no-color", "disable coloured output")
  .showHelpAfterError("(run with --help for usage)");

const c = () => colors(program.opts<{ color?: boolean }>().color === false ? false : undefined);
const port = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 65535)
    throw new InvalidArgumentError("Expected a port number.");
  return n;
};

program
  .command("start")
  .description("start the QueueLens server and dashboard")
  .option("-r, --redis <url>", "Redis URL (otherwise from REDIS_URL / config)")
  .option("-q, --queues <names>", "comma-separated queue names (default: discover)")
  .option("--prefix <prefix>", "BullMQ key prefix", undefined)
  .option("-p, --port <port>", "HTTP port (default 9300)", port)
  .option("--host <host>", "bind address (default 127.0.0.1)")
  .addOption(
    new Option("--payloads <mode>", "payload visibility").choices(["keys", "redacted", "full"]),
  )
  .option("--demo", "explore with a built-in in-memory demo workload (no Redis needed)")
  .action(
    async (o: {
      redis?: string;
      queues?: string;
      prefix?: string;
      port?: number;
      host?: string;
      payloads?: "keys" | "redacted" | "full";
      demo?: boolean;
    }) => {
      const base = loadConfig(process.cwd(), program.opts<{ config?: string }>().config).config;
      const env = { ...process.env };
      let apps = base.apps;
      if (o.redis || o.queues || o.prefix) {
        // CLI flags configure a single app; the URL goes through an env var so it never lands in logs.
        if (o.redis) env.QUEUELENS_CLI_REDIS_URL = o.redis;
        apps = [
          {
            ...base.apps[0]!,
            redisUrlEnv: o.redis ? "QUEUELENS_CLI_REDIS_URL" : base.apps[0]!.redisUrlEnv,
            queues: o.queues
              ? o.queues
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
              : base.apps[0]!.queues,
            prefix: o.prefix ?? base.apps[0]!.prefix,
          },
        ];
      }
      const config = parseConfig({
        ...base,
        apps,
        port: o.port ?? base.port,
        host: o.host ?? base.host,
        payloads: o.payloads ?? base.payloads,
      });
      const lens = await startQueueLens({ config, env, demo: o.demo });
      const col = c();
      process.stdout.write(
        `${col.bold("QueueLens")}${lens.mode === "demo" ? col.yellow(" · demo mode (in-memory queues, synthetic workload)") : ""}\n\n`,
      );
      for (const app of lens.service.status()) {
        process.stdout.write(
          `  ${app.connected ? col.green("●") : col.red("●")} ${col.bold(app.name)} ${col.dim(app.kind)} ${app.queues.length} queue(s)${app.error ? col.red(`  ${app.error}`) : ""}\n`,
        );
      }
      process.stdout.write(
        `\nDashboard:\n  ${col.cyan(lens.loginUrl)}\n  ${col.dim("(admin link: contains an access token; do not share it)")}\n`,
      );
      process.stdout.write(
        col.dim(`\nPayloads are shown as: ${config.payloads}. Health check: ${lens.url}healthz\n`),
      );
      const stop = async () => {
        await lens.close();
        process.exit(0);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    },
  );

program
  .command("init")
  .description(`create ${CONFIG_FILE}`)
  .option("-f, --force", "overwrite")
  .action((o: { force?: boolean }) => {
    const path = join(process.cwd(), CONFIG_FILE);
    if (existsSync(path) && !o.force)
      throw new OJError("QL_CONFIG_EXISTS", `${CONFIG_FILE} already exists.`, {
        hint: "Use --force to overwrite it.",
      });
    const input: ConfigInput = {
      port: 9300,
      apps: [{ name: "default", redisUrlEnv: "REDIS_URL", prefix: "bull" }],
      payloads: "keys",
      alerts: {
        webhookUrlEnv: "QUEUELENS_ALERT_WEBHOOK",
        rules: [
          {
            name: "failures",
            metric: "failed_count",
            threshold: 10,
            windowMinutes: 5,
            cooldownMinutes: 30,
          },
          {
            name: "redis-down",
            metric: "backend_down",
            threshold: 0,
            windowMinutes: 1,
            cooldownMinutes: 10,
          },
        ],
      },
    };
    parseConfig(input);
    writeFileSync(path, `${JSON.stringify(input, null, 2)}\n`);
    process.stdout.write(
      `${c().green("✔")} Created ${CONFIG_FILE}\nNext: ${c().bold("npx @oj-labs/queuelens start")}\n`,
    );
  });

/** Commands below talk to a running server through its API. */
function client(o: { url: string; tokenEnv: string }) {
  const token = process.env[o.tokenEnv];
  if (!token)
    throw new OJError("QL_TOKEN_MISSING", `${o.tokenEnv} is not set.`, {
      hint: "Export the admin or viewer token printed when the server started.",
    });
  return new QueueLensClient({ url: o.url, token });
}
const remote = (cmd: Command) =>
  cmd
    .option("--url <url>", "QueueLens server URL", "http://localhost:9300")
    .option("--token-env <name>", "env var with an access token", "QUEUELENS_ADMIN_TOKEN");

remote(program.command("status").description("print queue counts from a running server")).action(
  async (o: { url: string; tokenEnv: string }) => {
    const col = c();
    const { apps } = await client(o).overview();
    for (const app of apps) {
      process.stdout.write(
        `${app.connected ? col.green("●") : col.red("●")} ${col.bold(app.name)} ${col.dim(app.kind)}${app.error ? col.red(`  ${app.error}`) : ""}\n`,
      );
      const rows = app.queues.map((q) => [
        col.bold(q.name),
        String(q.counts.waiting),
        String(q.counts.active),
        String(q.counts.delayed),
        q.counts.failed ? col.red(String(q.counts.failed)) : "0",
        String(q.counts.completed),
        String(q.workers),
        q.paused ? col.yellow("paused") : "",
      ]);
      process.stdout.write(
        `${table([["QUEUE", "WAITING", "ACTIVE", "DELAYED", "FAILED", "COMPLETED", "WORKERS", ""].map((h) => col.dim(h)), ...rows], { align: ["left", "right", "right", "right", "right", "right", "right"] })}\n\n`,
      );
    }
    process.exitCode = apps.every((a) => a.connected) ? ExitCode.Success : ExitCode.Findings;
  },
);

remote(
  program
    .command("jobs")
    .description("list jobs in a queue")
    .argument("<queue>", "queue name")
    .addOption(
      new Option("-s, --state <state>", "job state").choices([...JOB_STATES]).default("failed"),
    )
    .option("-a, --app <name>", "app name", "default")
    .option("-n, --limit <n>", "max jobs", "20"),
).action(
  async (
    queue: string,
    o: { state: JobState; app: string; limit: string; url: string; tokenEnv: string },
  ) => {
    const col = c();
    const jobs = await client(o).jobs(o.app, queue, o.state, { limit: Number(o.limit) });
    if (!jobs.length) return void process.stdout.write(col.dim(`No ${o.state} jobs.\n`));
    process.stdout.write(
      `${table(jobs.map((j) => [col.bold(j.id), j.name, `${j.attemptsMade}${j.maxAttempts ? `/${j.maxAttempts}` : ""}`, j.durationMs !== undefined ? formatDuration(j.durationMs) : "", col.dim(new Date(j.createdAt).toLocaleString()), j.failedReason ? col.red(truncate(j.failedReason, 60)) : ""]))}\n`,
    );
  },
);

remote(
  program
    .command("retry")
    .description("retry a failed job (admin)")
    .argument("<queue>")
    .argument("<id>")
    .option("-a, --app <name>", "app name", "default"),
).action(async (queue: string, id: string, o: { app: string; url: string; tokenEnv: string }) => {
  const r = await client(o).retry(o.app, queue, id);
  process.stdout.write(`${r.ok ? c().green("✔") : c().red("✖")} ${r.message}\n`);
  process.exitCode = r.ok ? ExitCode.Success : ExitCode.Findings;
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
    process.exitCode = /CONFIG|MISSING|EXISTS/.test(err.code) ? ExitCode.Usage : ExitCode.Internal;
  } else if (err instanceof QueueLensApiError) {
    process.stderr.write(`${col.red("✖")} ${err.message} (HTTP ${err.status})\n`);
    process.exitCode =
      err.status === 401 || err.status === 403 ? ExitCode.Usage : ExitCode.Internal;
  } else if ((err as NodeJS.ErrnoException)?.code === "EADDRINUSE") {
    process.stderr.write(`${col.red("✖")} Port already in use. Choose another with --port.\n`);
    process.exitCode = ExitCode.Usage;
  } else if (String((err as { code?: string })?.code ?? "").startsWith("commander.")) {
    process.exitCode = ExitCode.Usage;
  } else {
    process.stderr.write(`${col.red("✖")} ${errorMessage(err)}\n`);
    process.exitCode = ExitCode.Internal;
  }
});
