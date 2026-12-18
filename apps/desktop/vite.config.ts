/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  resolve: {
    // Deep imports into Monaco's ESM build (blocked by its package `exports`), see
    // src/features/diff/monaco-core.js.
    alias: [
      {
        find: /^monaco-esm\//,
        replacement: fileURLToPath(
          new URL("./node_modules/monaco-editor/esm/vs/", import.meta.url),
        ),
      },
    ],
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: ["es2022", "safari16"],
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    // Files load from disk, not a network (ADR-058). The limit stays above Monaco (~4 MB),
    // which loads with the first diff, and still flags a main chunk that grows past it.
    chunkSizeWarningLimit: 4500,
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: false,
  },
});
