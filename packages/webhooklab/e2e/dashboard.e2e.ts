import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { parseConfig } from "../src/core/config.js";
import { MemoryRequestStore } from "../src/core/store.js";
import { startWebhookLab, type WebhookLab } from "../src/server/index.js";

const browserPath = [
  process.env.OJ_BROWSER_PATH,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => p && existsSync(p));

describe.skipIf(
  !browserPath || !existsSync(new URL("../dist/dashboard/index.html", import.meta.url)),
)("WebhookLab dashboard (browser)", () => {
  let browser: Browser;
  let lab: WebhookLab;
  let upstream: ReturnType<typeof createServer>;
  let upstreamUrl = "";
  const received: string[] = [];

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        received.push(b);
        res.end("ok");
      });
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/hook`;
    const config = parseConfig({ port: 0, dashboard: { port: 0 }, storage: { persist: false } });
    lab = await startWebhookLab({ config, store: new MemoryRequestStore(config.retention) });
    browser = await chromium.launch({ executablePath: browserPath, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    await lab?.close();
    upstream?.close();
  });

  it("shows live requests, details, and replays from the UI", async () => {
    const page = await browser.newPage();
    await page.goto(lab.dashboardLoginUrl!);
    await page.getByText("No requests yet.").waitFor();

    // Arrives over the WebSocket without reloading the page.
    await fetch(`${lab.captureUrl}/orders`, {
      method: "POST",
      body: JSON.stringify({ order: 1001, total: 49 }),
      headers: { "content-type": "application/json" },
    });
    await page.locator(".row", { hasText: "/webhooks/orders" }).click();
    await expect(page.locator(".detail-head h2").textContent()).resolves.toContain(
      "POST /webhooks/orders",
    );
    await expect(page.locator("pre.code").first().textContent()).resolves.toContain(
      '"order": 1001',
    );

    await page.getByRole("tab", { name: /Headers/ }).click();
    await page.getByText("content-type", { exact: true }).waitFor();

    await page.getByLabel("Replay target URL").fill(upstreamUrl);
    await page.getByRole("button", { name: "↻ Replay" }).click();
    await page.getByText(/Replayed → .* responded 200/).waitFor();
    expect(received).toEqual(['{"order":1001,"total":49}']);
    await page.locator(".tag.replay").first().waitFor();
  });

  it("collapses the sidebar, remembers it, and toggles with [", async () => {
    const page = await browser.newPage();
    await page.goto(lab.dashboardLoginUrl!);
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.locator(".app.collapsed").waitFor();
    await page.reload();
    await page.locator(".app.collapsed").waitFor();
    await page.locator("body").press("[");
    await expect.poll(async () => page.locator(".app.collapsed").count()).toBe(0);
    // The shortcut must not fire while typing in a field.
    await page.getByLabel("Search").press("[");
    await expect.poll(async () => page.locator(".app.collapsed").count()).toBe(0);
  });

  it("filters by search text", async () => {
    await fetch(`${lab.captureUrl}/github`, { method: "POST", body: '{"action":"opened"}' });
    const page = await browser.newPage();
    await page.goto(lab.dashboardLoginUrl!);
    await page.getByLabel("Search").fill("opened");
    await expect.poll(async () => page.locator(".row").count()).toBe(1);
  });
});
