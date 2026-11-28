import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { demoRunner } from "./scripts/demo-runner.ts";

// The public testnet REST and EVM RPC send no CORS headers: dev and preview forward /rest and /evm to them.
const rest = {
  "/rest": {
    target: "https://api-testnet.qore.host",
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/rest/, ""),
  },
  "/evm": {
    target: "https://evm-testnet.qore.host",
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/evm/, ""),
  },
};

// SETOFF_BASE lets the static build live under a sub-path (for example "/setoff/" on GitHub Pages).
export default defineConfig({
  base: process.env.SETOFF_BASE ?? "./",
  // demoRunner applies to `vite` (dev) only: the static build and `vite preview` replay the recorded run.
  plugins: [react(), demoRunner()],
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  server: { port: Number(process.env.PORT ?? 5199), strictPort: true, proxy: rest },
  preview: { port: 5198, strictPort: true, proxy: rest },
  test: { environment: "node" },
} as never);
