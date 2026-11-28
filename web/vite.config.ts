import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// SETOFF_BASE lets the static build live under a sub-path (for example "/setoff/" on GitHub Pages).
export default defineConfig({
  base: process.env.SETOFF_BASE ?? "./",
  plugins: [react()],
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  server: { port: 5199, strictPort: true },
  test: { environment: "node" },
} as never);
