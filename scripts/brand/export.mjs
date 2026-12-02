// Exports PNG versions of the OJ Labs app icon from the SVG source of truth.
//   node scripts/brand/export.mjs
// Requires a local Chromium-based browser (set OJ_BROWSER_PATH if not in a standard location).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const brand = join(root, "docs", "assets", "brand");
const browserPath = [
  process.env.OJ_BROWSER_PATH,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((p) => p && existsSync(p));
if (!browserPath) throw new Error("No Chromium-based browser found. Set OJ_BROWSER_PATH.");

const icon = readFileSync(join(brand, "oj-labs-icon.svg"), "utf8");
const browser = await chromium.launch({ executablePath: browserPath });
try {
  for (const size of [512, 192, 32]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(
      `<body style="margin:0;background:transparent">${icon.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body>`,
    );
    await page.screenshot({ path: join(brand, `oj-labs-icon-${size}.png`), omitBackground: true });
    await page.close();
    console.log(`✔ oj-labs-icon-${size}.png`);
  }
} finally {
  await browser.close();
}
