// Captures README/docs screenshots from the real, running tools. Nothing here is mocked:
//   - terminal shots run the built CLIs and render their ANSI output
//   - dashboard shots start the real servers and drive them with real HTTP requests
//   - the playground shot serves the production build of apps/playground
//
// Requirements: `pnpm build` (and `pnpm --filter @oj-labs/playground build`), and a local
// Chromium-based browser. Set OJ_BROWSER_PATH if Chrome/Edge are not in a standard location.
//
//   node scripts/screenshots/capture.mjs [migrateguard|project-doctor|webhooklab|queuelens|playground ...]

import { execFileSync } from "node:child_process";
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { ansiToHtml } from "./ansi.mjs";

const root = new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const outDir = join(root, "docs", "assets", "screenshots");
const docsPublic = join(root, "apps", "docs", "public", "screenshots");
mkdirSync(outDir, { recursive: true });
mkdirSync(docsPublic, { recursive: true });

const WIDTH = 1280;
const HEIGHT = 800;

function browserPath() {
  const candidates = [
    process.env.OJ_BROWSER_PATH,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("No Chromium-based browser found. Set OJ_BROWSER_PATH.");
  return found;
}

const save = async (page, name, options = {}) => {
  const path = join(outDir, name);
  await page.screenshot({ path, ...options });
  copyFileSync(path, join(docsPublic, name));
  console.log(`✔ ${name}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs a CLI and returns its stdout with colours forced on. Exit codes are expected to vary. */
function runCli(args, cwd, env = {}) {
  try {
    return execFileSync(process.execPath, args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, FORCE_COLOR: "1", NO_COLOR: "", CI: "", COLUMNS: "100", ...env },
    });
  } catch (err) {
    return err.stdout ?? "";
  }
}

async function terminalShot(browser, name, title, command, output) {
  const page = await browser.newPage({
    viewport: { width: WIDTH, height: 600 },
    deviceScaleFactor: 2,
  });
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body { margin: 0; background: #e7e5e4; font-family: ui-sans-serif, system-ui, "Segoe UI", sans-serif; }
    .wrap { padding: 36px; }
    .win { background: #0e0d0c; border-radius: 12px; box-shadow: 0 20px 50px rgb(0 0 0 / .25); overflow: hidden; border: 1px solid #292524; }
    .bar { height: 38px; display: flex; align-items: center; gap: 8px; padding: 0 16px; background: #1c1917; border-bottom: 1px solid #292524; }
    .dot { width: 12px; height: 12px; border-radius: 50%; } .r { background: #ef4444; } .y { background: #eab308; } .g { background: #22c55e; }
    .title { margin-left: 12px; color: #a8a29e; font-size: 13px; }
    pre { margin: 0; padding: 20px 24px 26px; color: #e7e5e4; font: 14px/1.6 "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace; white-space: pre-wrap; }
    .prompt { color: #2dd4bf; } .cmd { color: #f5f5f4; }
  </style></head><body><div class="wrap"><div class="win"><div class="bar"><span class="dot r"></span><span class="dot y"></span><span class="dot g"></span><span class="title">${title}</span></div>
  <pre><span class="prompt">$</span> <span class="cmd">${command}</span>\n\n${ansiToHtml(output.trimEnd())}</pre></div></div></body></html>`;
  await page.setContent(html);
  const box = await page.locator(".wrap").boundingBox();
  // fullPage lets the clip extend past the viewport for long outputs.
  await save(page, name, {
    fullPage: true,
    clip: { x: 0, y: 0, width: WIDTH, height: Math.ceil(box.height) },
  });
  await page.close();
}

async function migrateguard(browser) {
  const dir = mkdtempSync(join(tmpdir(), "oj-shot-mg-"));
  cpSync(join(root, "examples/postgres"), dir, {
    recursive: true,
    filter: (s) => !s.includes("node_modules"),
  });
  copyFileSync(
    join(root, "examples/postgres/pending/20250301000000_risky_change.sql"),
    join(dir, "migrations/20250301000000_risky_change.sql"),
  );
  const out = runCli([join(root, "packages/migrateguard/dist/cli.js"), "check"], dir);
  await terminalShot(
    browser,
    "migrateguard-terminal.png",
    "migrateguard",
    "npx @oj-labs/migrateguard check",
    out,
  );
}

async function projectDoctor(browser) {
  const dir = mkdtempSync(join(tmpdir(), "oj-shot-pd-"));
  const write = (p, c) => {
    mkdirSync(join(dir, p, ".."), { recursive: true });
    writeFileSync(join(dir, p), typeof c === "string" ? c : JSON.stringify(c, null, 2));
  };
  // A realistic Next.js app with a few typical problems. No real secrets are involved.
  write("package.json", {
    name: "my-application",
    private: true,
    packageManager: "pnpm@9.15.4",
    engines: { node: ">=20" },
    scripts: {
      dev: "next dev",
      build: "next build",
      start: "next start",
      lint: "eslint .",
      test: "vitest run",
    },
    dependencies: {
      next: "15.1.0",
      react: "19.0.0",
      "react-dom": "19.0.0",
      "@prisma/client": "6.1.0",
    },
    devDependencies: {
      typescript: "5.7.2",
      eslint: "9.17.0",
      prettier: "3.4.2",
      vitest: "2.1.8",
      prisma: "6.1.0",
    },
  });
  write(
    "pnpm-lock.yaml",
    "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      next:\n        specifier: 15.1.0\n      react:\n        specifier: 19.0.0\n      react-dom:\n        specifier: 19.0.0\n      '@prisma/client':\n        specifier: 6.1.0\n    devDependencies:\n      typescript:\n        specifier: 5.7.2\n      eslint:\n        specifier: 9.17.0\n      prettier:\n        specifier: 3.4.2\n      vitest:\n        specifier: 2.1.8\n      prisma:\n        specifier: 6.1.0\n",
  );
  write(
    "tsconfig.json",
    '{ "compilerOptions": { "strict": true, "paths": { "@/*": ["./src/*"] } } }\n',
  );
  write("eslint.config.mjs", "export default [];\n");
  write(".prettierrc", "{}\n");
  write(".editorconfig", "root = true\n");
  write("README.md", "# my-application\n");
  write(".gitignore", "node_modules/\n.next/\n.env\n");
  write(".env.example", "DATABASE_URL=\nNEXTAUTH_SECRET=\n");
  write(
    ".env.production",
    "DATABASE_URL=postgres://app@db.internal/app\nNEXTAUTH_SECRET=\nSTRIPE_SECRET_KEY=set-in-vault\n",
  );
  write(
    "src/lib/env.ts",
    "export const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;\nexport const db = process.env.DATABASE_URL;\nexport const auth = process.env.NEXTAUTH_SECRET;\n",
  );
  write(
    "src/app/page.tsx",
    'import { db } from "@/lib/env";\nexport default function Page() { return db; }\n',
  );
  write(
    "Dockerfile",
    'FROM node:22-alpine\nWORKDIR /app\nCOPY . .\nRUN corepack enable && pnpm install --frozen-lockfile && pnpm build\nCMD ["pnpm", "start"]\n',
  );
  write(
    ".github/workflows/ci.yml",
    "name: CI\non: [pull_request]\npermissions:\n  contents: read\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n      - run: pnpm install && pnpm test\n",
  );
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const out = runCli([join(root, "packages/project-doctor/dist/cli.js"), "check"], dir);
  await terminalShot(
    browser,
    "project-doctor-terminal.png",
    "project-doctor",
    "npx @oj-labs/project-doctor check",
    out,
  );
}

async function webhooklab(browser) {
  const wl = await import(pathToFileURL(join(root, "packages/webhooklab/dist/index.js")).href);
  // A real upstream "app" that the endpoint forwards to.
  const app = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const failing = body.includes("invoice.payment_failed");
      res.writeHead(failing ? 500 : 200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(failing ? { error: "handler threw: missing customer" } : { received: true }),
      );
    });
  });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const appUrl = `http://127.0.0.1:${app.address().port}/api/webhooks`;
  const secret = "whsec_screenshot_demo_secret";
  const config = wl.parseConfig({
    port: 0,
    dashboard: { port: 0 },
    storage: { persist: false },
    endpoints: [
      {
        name: "stripe",
        path: "/webhooks/stripe",
        forward: `${appUrl}/stripe`,
        signature: { provider: "stripe", secretEnv: "SHOT_STRIPE_SECRET" },
      },
      {
        name: "github",
        path: "/webhooks/github",
        forward: `${appUrl}/github`,
        signature: { provider: "github", secretEnv: "SHOT_GITHUB_SECRET" },
      },
      { name: "paystack", path: "/webhooks/paystack", response: { status: 200 } },
    ],
  });
  const lab = await wl.startWebhookLab({
    config,
    env: { SHOT_STRIPE_SECRET: secret, SHOT_GITHUB_SECRET: "gh_demo" },
  });
  const base = lab.captureUrl.replace("/webhooks/stripe", "");
  const send = async (path, payload, headers = {}) => {
    const body = JSON.stringify(payload);
    return fetch(`${base}${path}`, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)",
        ...headers,
      },
    });
  };
  const stripe = (type, object) => {
    const payload = {
      id: `evt_${Math.random().toString(36).slice(2, 16)}`,
      object: "event",
      api_version: "2024-12-18",
      created: Math.floor(Date.now() / 1000),
      type,
      livemode: false,
      data: { object },
    };
    return send(
      "/webhooks/stripe",
      payload,
      wl.sign("stripe", { body: JSON.stringify(payload), secret }),
    );
  };
  await stripe("customer.created", { id: "cus_R2x9", email: "ada@example.com" });
  await send(
    "/webhooks/github",
    {
      action: "opened",
      number: 42,
      pull_request: { title: "Add migration safety checks", user: { login: "octocat" } },
      repository: { full_name: "acme/api" },
    },
    {
      "x-github-event": "pull_request",
      "user-agent": "GitHub-Hookshot/abc123",
      ...wl.sign("github", {
        body: JSON.stringify({
          action: "opened",
          number: 42,
          pull_request: { title: "Add migration safety checks", user: { login: "octocat" } },
          repository: { full_name: "acme/api" },
        }),
        secret: "gh_demo",
      }),
    },
  );
  await send(
    "/webhooks/paystack",
    {
      event: "charge.success",
      data: { reference: "T685312322670591", amount: 250000, currency: "NGN", status: "success" },
    },
    { "x-paystack-signature": "0".repeat(128), "user-agent": "Paystack" },
  );
  const failed = await stripe("invoice.payment_failed", {
    id: "in_1QAbc",
    customer: "cus_R2x9",
    amount_due: 4900,
    attempt_count: 2,
  });
  await stripe("checkout.session.completed", {
    id: "cs_test_a1B2c3",
    amount_total: 4900,
    currency: "usd",
    customer_details: { email: "ada@example.com" },
    payment_status: "paid",
  });
  await lab.replay(failed.headers.get("x-webhooklab-event-id"));
  const target = await stripe("invoice.paid", {
    id: "in_1QAbc",
    customer: "cus_R2x9",
    amount_paid: 4900,
    status: "paid",
  });
  const targetId = target.headers.get("x-webhooklab-event-id");

  const page = await browser.newPage({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 2,
    colorScheme: "light",
  });
  await page.goto(lab.dashboardLoginUrl);
  await page.waitForSelector(".row");
  await page
    .locator(".row", { hasText: targetId.slice(-6) })
    .first()
    .click()
    .catch(() => page.locator(".row").first().click());
  await page.waitForSelector(".detail-head h2");
  await sleep(400);
  await save(page, "webhooklab-dashboard.png");
  await page.close();
  await lab.close();
  app.close();
}

async function queuelens(browser) {
  const ql = await import(pathToFileURL(join(root, "packages/queuelens/dist/index.js")).href);
  const lens = await ql.startQueueLens({
    config: ql.parseConfig({ port: 0, pollIntervalSeconds: 2 }),
    demo: true,
    env: {},
  });
  console.log("  waiting for the demo workload to build up history…");
  await sleep(150_000);
  await lens.service.pollAll();
  const page = await browser.newPage({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 2,
    colorScheme: "light",
  });
  await page.goto(lens.loginUrl);
  await page.waitForSelector(".tile");
  await sleep(1500);
  await save(page, "queuelens-dashboard.png");
  await page.close();
  await lens.close();
}

async function playground(browser) {
  const dist = join(root, "apps/playground/dist");
  if (!existsSync(join(dist, "index.html")))
    throw new Error("Build the playground first: pnpm --filter @oj-labs/playground build");
  const types = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
  };
  const server = createServer((req, res) => {
    const path = join(dist, req.url === "/" ? "index.html" : req.url.split("?")[0]);
    if (!existsSync(path)) return void (res.writeHead(404), res.end());
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    res.end(readFileSync(path));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const page = await browser.newPage({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 2,
    colorScheme: "light",
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/#permissions`);
  await page.getByRole("button", { name: "Author edits someone else's post" }).click();
  await page.waitForSelector(".verdict");
  await sleep(300);
  await save(page, "permissionkit-playground.png");
  await page.close();
  server.close();
}

const all = { migrateguard, "project-doctor": projectDoctor, webhooklab, queuelens, playground };
const selected = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(all);
const browser = await chromium.launch({ executablePath: browserPath(), headless: true });
try {
  for (const name of selected) {
    if (!all[name])
      throw new Error(`Unknown screenshot "${name}". Options: ${Object.keys(all).join(", ")}`);
    await all[name](browser);
  }
} finally {
  await browser.close();
}
