import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "integrations/express": "src/integrations/express.ts",
    "integrations/fastify": "src/integrations/fastify.ts",
    "integrations/nestjs": "src/integrations/nestjs.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: true,
  // Browser/edge compatible: no Node built-ins are used by the core.
  platform: "neutral",
  target: "es2022",
});
