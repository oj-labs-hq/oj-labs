import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Served from a sub-path when deployed with the docs site.
  base: process.env.PLAYGROUND_BASE ?? "/",
  server: { port: 5175 },
});
