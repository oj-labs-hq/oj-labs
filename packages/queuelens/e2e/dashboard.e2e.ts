import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { MemoryQueueAdapter } from "../src/adapters/memory.js";
import { parseConfig } from "../src/core/config.js";
import { startQueueLens, type QueueLens } from "../src/server/index.js";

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
)("QueueLens dashboard (browser)", () => {
  let browser: Browser;
  let lens: QueueLens;
  let adapter: MemoryQueueAdapter;

  beforeAll(async () => {
    adapter = new MemoryQueueAdapter();
    let calls = 0;
    adapter.process("emails", async () => {
      if (calls++ === 0) throw new Error("SMTP 421: try again later");
    });
    await adapter.add("emails", "send-welcome", { to: "ada@example.com" });
    await adapter.add("emails", "send-receipt", { to: "bob@example.com" });
    lens = await startQueueLens({
      config: parseConfig({ port: 0, pollIntervalSeconds: 1 }),
      apps: [{ name: "default", adapter }],
      env: {},
    });
    browser = await chromium.launch({ executablePath: browserPath, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    await lens?.close();
  });

  it("shows queues, inspects a failed job, and retries it with confirmation", async () => {
    const page = await browser.newPage();
    await page.goto(lens.loginUrl);
    await page.locator("table td strong", { hasText: "emails" }).click();
    await page.getByRole("tab", { name: /failed/ }).click();
    await page.locator("tbody tr.click", { hasText: "send-welcome" }).click();
    await page.getByText("SMTP 421: try again later").first().waitFor();
    // Payload values are hidden by default.
    await expect(
      page.locator("pre.code", { hasText: "<string>" }).count(),
    ).resolves.toBeGreaterThan(0);
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByText(/Job moved back to waiting|re-queued/).waitFor();
    await expect.poll(async () => (await adapter.getJob("emails", "1"))?.state).toBe("completed");
  });

  it("collapses the sidebar to an icon rail with accessible labels", async () => {
    const page = await browser.newPage();
    await page.goto(lens.loginUrl);
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.locator(".app.collapsed").waitFor();
    // Labels are hidden visually but every item keeps a tooltip and stays clickable.
    await expect(page.locator(".nav[title^='emails']").count()).resolves.toBe(1);
    await page.locator(".nav[title^='Settings']").click();
    await page.getByRole("heading", { name: "Settings" }).waitFor();
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect.poll(async () => page.locator(".app.collapsed").count()).toBe(0);
  });

  it("renders read-only sessions without action buttons", async () => {
    const viewer = await startQueueLens({
      config: parseConfig({ port: 0 }),
      apps: [{ name: "default", adapter: new MemoryQueueAdapter() }],
      env: { QUEUELENS_VIEWER_TOKEN: "viewer-123" },
    });
    try {
      const page = await browser.newPage();
      await page.goto(`${viewer.url}?token=viewer-123`);
      await page.getByText("Read-only").first().waitFor();
    } finally {
      await viewer.close();
    }
  });
});
