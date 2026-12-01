import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react()],
  base: "/",
  build: {
    outDir: fileURLToPath(new URL("../dist/dashboard", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    // During `pnpm dev:dashboard`, proxy API calls to a running `webhooklab listen`.
    proxy: { "/api": { target: "http://127.0.0.1:8788", ws: true } },
  },
});
