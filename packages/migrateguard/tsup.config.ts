import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: { index: "src/index.ts", browser: "src/browser.ts" },
    format: ["esm", "cjs"],
    dts: true,
    clean: true,
    sourcemap: true,
    target: "node20",
    // Internal workspace packages are bundled so users install one package, not three.
    noExternal: [/^@oj-labs\//],
    external: ["pg", "mysql2", "mysql2/promise"],
  },
  {
    entry: { cli: "src/cli/index.ts" },
    format: ["esm"],
    sourcemap: true,
    target: "node20",
    noExternal: [/^@oj-labs\//],
    external: ["pg", "mysql2", "mysql2/promise"],
    banner: { js: "#!/usr/bin/env node" },
  },
]);
