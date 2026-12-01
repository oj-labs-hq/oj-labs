import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    // CLI tests spawn processes; Windows CI runners are slow to start Node.
    hookTimeout: 30_000,
  },
});
