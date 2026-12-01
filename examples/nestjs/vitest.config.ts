import { defineConfig } from "vitest/config";

// NestJS relies on TypeScript's legacy decorators; esbuild reads this from tsconfig.json.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
