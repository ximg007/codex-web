import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GATEWAY_PORT = process.env.GATEWAY_PORT || "8099";
const GATEWAY_HTTP = `http://127.0.0.1:${GATEWAY_PORT}`;
const GATEWAY_WS = `ws://127.0.0.1:${GATEWAY_PORT}`;

const CHUNK_WARN_KB = 500;
/**
 * 允许超过 CHUNK_WARN_KB 的 chunk：必须只通过动态 import() 按需加载，且本身无法再拆分。
 * - encoding：jschardet 是单个约 1.1 MB 的模块（字符集语言模型表），
 *   仅在 text-encoding.ts 里 `import("jschardet")` 时加载，不进首屏。
 */
const LAZY_LARGE_CHUNKS = new Set(["encoding"]);

/** 替代 Vite 全局 chunkSizeWarningLimit：对白名单之外的大 chunk 照常告警，
 *  并在白名单 chunk 被静态引用（会进首屏）时告警。 */
function chunkSizeGuard(): Plugin {
  return {
    name: "codex-web:chunk-size-guard",
    apply: "build",
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((o) => o.type === "chunk");
      for (const chunk of chunks) {
        const kb = Buffer.byteLength(chunk.code) / 1000;
        if (LAZY_LARGE_CHUNKS.has(chunk.name)) {
          const staticImporters = chunks
            .filter((c) => c.imports.includes(chunk.fileName))
            .map((c) => c.fileName);
          if (staticImporters.length > 0) {
            this.warn(
              `lazy chunk "${chunk.name}" (${kb.toFixed(0)} kB) is statically imported by ${staticImporters.join(", ")}; keep it behind import().`,
            );
          }
          continue;
        }
        if (kb > CHUNK_WARN_KB) {
          this.warn(
            `chunk "${chunk.fileName}" is ${kb.toFixed(0)} kB (> ${CHUNK_WARN_KB} kB); split it with import() or manualChunks.`,
          );
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), chunkSizeGuard()],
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
    // 体积检查交给 chunkSizeGuard（见上），避免对按需加载的 encoding chunk 误报
    chunkSizeWarningLimit: Number.POSITIVE_INFINITY,
    rollupOptions: {
      output: {
        manualChunks: {
          // react-dom 的主体在 react-dom/client，只写 "react-dom" 会把它留在主包
          "react-vendor": ["react", "react-dom", "react-dom/client", "react-router-dom"],
          "markdown": ["react-markdown", "remark-gfm", "rehype-highlight"],
          "encoding": ["jschardet"],
          "icons": ["lucide-react"],
          "virtual": ["@tanstack/react-virtual"],
        },
      },
    },
  },
});
