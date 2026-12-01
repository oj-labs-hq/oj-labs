import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: { index: "src/index.ts", signatures: "src/signatures.ts" },
    format: ["esm", "cjs"],
    dts: true,
    // The dashboard build (vite) writes into dist/dashboard first; do not wipe it.
    clean: false,
    sourcemap: true,
    target: "node20",
    shims: true,
    noExternal: [/^@oj-labs\//],
  },
  {
    entry: { cli: "src/cli/index.ts" },
    format: ["esm"],
    sourcemap: true,
    target: "node20",
    noExternal: [/^@oj-labs\//],
    banner: { js: "#!/usr/bin/env node" },
  },
]);
