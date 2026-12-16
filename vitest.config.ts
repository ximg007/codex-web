import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup-storage.ts"],
    // Keep every gateway test away from the real bot definitions in ~/.local/share/codex-web/bots.
    env: { CODEX_WEB_BOTS_DIR: resolve(__dirname, "server/fixtures/bots-none-for-tests") },
  },
});
