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
const mark = readFileSync(join(brand, "oj-labs-mark-on-dark.svg"), "utf8");
const browser = await chromium.launch({ executablePath: browserPath });
try {
  // Social preview (GitHub repository card, Open Graph): 1280×640.
  const og = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await og.setContent(`<!doctype html><html><head><style>
    body { margin:0; width:1280px; height:640px; background:#0e0d0c; color:#f5f5f4;
      font-family: Inter, "Segoe UI", system-ui, sans-serif; display:flex; flex-direction:column; justify-content:center; padding:0 96px; box-sizing:border-box; position:relative; }
    .row { display:flex; align-items:center; gap:28px; }
    .row svg { width:150px; height:auto; }
    h1 { margin:0; font-size:88px; font-weight:800; letter-spacing:-0.03em; }
    p { margin:28px 0 0; font-size:38px; color:#d6d3d1; font-weight:500; letter-spacing:-0.01em; }
    ul { display:flex; gap:14px; padding:0; margin:44px 0 0; list-style:none; flex-wrap:wrap; }
    li { font-size:22px; color:#a8a29e; border:1px solid #292524; border-radius:999px; padding:8px 18px; }
    .bar { position:absolute; left:0; right:0; bottom:0; height:10px; background:#0f766e; }
    .url { position:absolute; right:96px; top:64px; font-size:22px; color:#78716c; }
  </style></head><body>
    <div class="url">github.com/oj-labs-hq/oj-labs</div>
    <div class="row">${mark}<h1>OJ Labs</h1></div>
    <p>Tools that make developers more productive.</p>
    <ul><li>MigrateGuard</li><li>WebhookLab</li><li>PermissionKit</li><li>QueueLens</li><li>Project Doctor</li></ul>
    <div class="bar"></div>
  </body></html>`);
  await og.screenshot({ path: join(brand, "social-preview.png") });
  await og.close();
  console.log("✔ social-preview.png");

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
