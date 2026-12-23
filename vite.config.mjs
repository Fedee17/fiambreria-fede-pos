import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cashierOffline } from "./scripts/cashier-offline-plugin.mjs";

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist/client",
    rollupOptions: {
      input: {
        desktop: fileURLToPath(new URL("./index.html", import.meta.url)),
        cashier: fileURLToPath(new URL("./caja/index.html", import.meta.url)),
      },
    },
  },
  optimizeDeps: {
    noDiscovery: true,
    include: ["react-dom/client"],
  },
  server: {
    host: "0.0.0.0",
    allowedHosts: ["terminal.local"],
    fs: {
      allow: [process.cwd()],
    },
    warmup: {
      clientFiles: ["./src/main.jsx"],
    },
  },
  plugins: [react(), cashierOffline()],
});
