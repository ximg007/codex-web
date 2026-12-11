/**
 * Production server: starts the Codex app-server daemon and serves the built SPA.
 * In dev mode, use `npm run dev` (Vite) which proxies /ws to the app-server.
 *
 * Usage: node server.mjs [--port 5180] [--app-server-port 8099]
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || "5180", 10);
const APP_SERVER_PORT = parseInt(process.env.APP_SERVER_PORT || "8099", 10);

// MIME types
const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// Start the Codex app-server
console.log(`Starting codex app-server on ws://127.0.0.1:${APP_SERVER_PORT}...`);
const appServer = spawn(
  "codex",
  ["app-server", "--listen", `ws://127.0.0.1:${APP_SERVER_PORT}`],
  { stdio: ["pipe", "pipe", "inherit"] },
);

appServer.stdout?.on("data", (data) => {
  const text = data.toString();
  if (text.includes("listening on")) {
    console.log(text.trim());
  }
});

appServer.on("error", (err) => {
  console.error("Failed to start codex app-server:", err.message);
  console.error("Make sure `codex` is in your PATH.");
  process.exit(1);
});

// Serve static files with SPA fallback
const distDir = join(__dirname, "dist");

const server = createServer((req, res) => {
  // Health check
  if (req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }

  let filePath = join(distDir, normalize(req.url || "/"));
  if (!filePath.startsWith(distDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  if (!existsSync(filePath) || req.url === "/") {
    filePath = join(distDir, "index.html");
  }

  try {
    const data = readFileSync(filePath);
    const ext = extname(filePath);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  } catch {
    // SPA fallback
    try {
      const index = readFileSync(join(distDir, "index.html"));
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(index);
    } catch {
      res.writeHead(404);
      res.end("Not found. Run `npm run build` first.");
    }
  }
});

// WebSocket proxy to the app-server
import { WebSocketServer, WebSocket } from "ws";

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (clientWs) => {
  const appWs = new WebSocket(`ws://127.0.0.1:${APP_SERVER_PORT}`);

  let appReady = false;
  const buffer = [];

  appWs.on("open", () => {
    appReady = true;
    for (const msg of buffer) appWs.send(msg);
    buffer.length = 0;
  });

  appWs.on("message", (data) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(data.toString());
    }
  });

  appWs.on("close", () => {
    if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
  });

  appWs.on("error", () => {
    if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
  });

  clientWs.on("message", (data) => {
    if (appReady) {
      appWs.send(data.toString());
    } else {
      buffer.push(data.toString());
    }
  });

  clientWs.on("close", () => appWs.close());
});

// Wait a moment for app-server to be ready, then start HTTP
setTimeout(() => {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`\n  Codex Web running at http://127.0.0.1:${PORT}`);
    console.log(`  App server at ws://127.0.0.1:${APP_SERVER_PORT}`);
    console.log(`\n  Press Ctrl+C to stop.\n`);
  });
}, 1500);

// Cleanup
process.on("SIGINT", () => {
  console.log("\nShutting down...");
  appServer.kill("SIGTERM");
  process.exit(0);
});
