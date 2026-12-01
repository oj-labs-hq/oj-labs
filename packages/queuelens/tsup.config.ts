import { defineConfig } from "tsup";

const external = ["bullmq", "ioredis", "pg"];

export default defineConfig([
  {
    entry: { index: "src/index.ts" },
    format: ["esm", "cjs"],
    dts: true,
    clean: false, // dist/dashboard is produced by vite first
    sourcemap: true,
    target: "node20",
    shims: true,
    noExternal: [/^@oj-labs\//],
    external,
  },
  {
    entry: { cli: "src/cli/index.ts" },
    format: ["esm"],
    sourcemap: true,
    target: "node20",
    noExternal: [/^@oj-labs\//],
    external,
    banner: { js: "#!/usr/bin/env node" },
  },
]);
