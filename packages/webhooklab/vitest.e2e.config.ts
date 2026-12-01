import { defineConfig } from "vitest/config";

// Browser end-to-end tests. They drive the built dashboard in a real Chromium-based browser via
// playwright-core and are skipped when no browser is found (set OJ_BROWSER_PATH to override).
export default defineConfig({
  test: { include: ["e2e/**/*.e2e.ts"], testTimeout: 60_000, hookTimeout: 60_000 },
});
