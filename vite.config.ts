import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GATEWAY_PORT = process.env.GATEWAY_PORT || "8099";
const GATEWAY_HTTP = `http://127.0.0.1:${GATEWAY_PORT}`;
const GATEWAY_WS = `ws://127.0.0.1:${GATEWAY_PORT}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 5180,
    host: "127.0.0.1",
    proxy: {
      "/ws": {
        target: GATEWAY_WS,
        ws: true,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReqWs", (proxyReq) => {
            proxyReq.removeHeader("origin");
          });
        },
      },
      "/gw": {
        target: GATEWAY_WS,
        ws: true,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReqWs", (proxyReq) => {
            proxyReq.removeHeader("origin");
          });
        },
      },
      "/api": {
        target: GATEWAY_HTTP,
        changeOrigin: true,
      },
      "/healthz": {
        target: GATEWAY_HTTP,
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom", "react-router-dom"],
          "markdown": ["react-markdown", "remark-gfm", "rehype-highlight"],
          "encoding": ["jschardet"],
        },
      },
    },
  },
});
