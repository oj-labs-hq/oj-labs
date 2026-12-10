import { defineConfig } from "vitest/config";

// PGlite boots a full PostgreSQL in WebAssembly, which can exceed Vitest's 5s default on CI.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
});
