/**
 * Codex Web Control Plane Gateway (`codex-gateway`) + Static SPA Server.
 *
 * Attaches directly to the managed `codex app-server daemon` over `ws+unix://`
 * (eliminating CLI vs managed daemon version splits) with an authenticated
 * `--ws-auth capability-token` fallback when no daemon is running.
 *
 * Usage: node server.mjs [--port 5180] [--app-server-port 18099]
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { WebSocketServer } from "ws";
import {
  isAllowedLoopbackHost,
  isAllowedLoopbackOrigin,
  normalizeRequestPathname,
  resolveSafeStaticPath,
} from "./server-security.mjs";
import { GatewayStore } from "./server/store.mjs";
import { createEngineAdapter, resolveEngineConfig } from "./server/engine-factory.mjs";
import { CodexGateway } from "./server/gateway.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

function parseCliPort(flagName, envFallback) {
  const idx = process.argv.indexOf(flagName);
  if (idx !== -1 && process.argv[idx + 1]) {
    const parsed = parseInt(process.argv[idx + 1], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return parseInt(envFallback, 10);
}

const PORT = parseCliPort("--port", process.env.PORT || "5180");
const FALLBACK_APP_SERVER_PORT = parseCliPort(
  "--app-server-port",
  process.env.APP_SERVER_PORT || "18099",
);
const ALLOWED_PORTS = (process.env.ALLOWED_ORIGIN_PORTS || String(PORT))
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
if (!ALLOWED_PORTS.includes(String(PORT))) {
  ALLOWED_PORTS.push(String(PORT));
}

// MIME types
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const COMPRESSIBLE_EXTS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".svg",
  ".md",
  ".txt",
]);
const GZIP_MIN_BYTES = 1024;
const MAX_STATIC_CACHE_ENTRIES = 128;
const staticCache = new Map();

async function loadStaticAsset(filePath, immutable) {
  const cached = staticCache.get(filePath);
  if (cached && immutable) {
    return cached;
  }

  const info = await stat(filePath);
  if (info.isDirectory()) {
    return null;
  }
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return cached;
  }

  const raw = await readFile(filePath);
  const ext = extname(filePath);
  const gzip =
    COMPRESSIBLE_EXTS.has(ext) && raw.byteLength >= GZIP_MIN_BYTES
      ? gzipSync(raw, { level: 6 })
      : null;
  const entry = { raw, gzip, ext, mtimeMs: info.mtimeMs, size: info.size };

  if (staticCache.size >= MAX_STATIC_CACHE_ENTRIES && !staticCache.has(filePath)) {
    const oldestKey = staticCache.keys().next().value;
    if (oldestKey !== undefined) staticCache.delete(oldestKey);
  }
  staticCache.set(filePath, entry);
  return entry;
}

function sendStaticAsset(req, res, entry, pathname) {
  const acceptEncoding = String(req.headers["accept-encoding"] || "");
  const useGzip = Boolean(entry.gzip && /\bgzip\b/i.test(acceptEncoding));
  const body = useGzip ? entry.gzip : entry.raw;
  const headers = {
    "Content-Type": MIME[entry.ext] || "application/octet-stream",
    "Content-Length": String(body.byteLength),
  };
  if (entry.ext === ".html") {
    headers["Cache-Control"] = "no-cache, no-store, must-revalidate";
  } else if (pathname.startsWith("/assets/")) {
    headers["Cache-Control"] = "public, max-age=31536000, immutable";
  }
  if (entry.gzip) {
    headers["Vary"] = "Accept-Encoding";
  }
  if (useGzip) {
    headers["Content-Encoding"] = "gzip";
  }
  res.writeHead(200, headers);
  if ((req.method || "GET").toUpperCase() === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}

const store = new GatewayStore();
const initialEngineConfig = resolveEngineConfig({ store, env: process.env });
const engine = createEngineAdapter({
  ...initialEngineConfig,
  fallbackPort: FALLBACK_APP_SERVER_PORT,
});
const gateway = new CodexGateway({
  engine,
  store,
  engineFactory: (cfg) =>
    createEngineAdapter({
      ...cfg,
      fallbackPort: FALLBACK_APP_SERVER_PORT,
    }),
  enableDesktopNotifications: process.env.CODEX_WEB_DESKTOP_NOTIFICATIONS !== "0",
  enableMagpieSync: true,
});

// Serve static files with SPA fallback
const distDir = join(__dirname, "dist");

const server = createServer(async (req, res) => {
  if (!isAllowedLoopbackHost(req.headers.host, ALLOWED_PORTS)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Forbidden host" }));
    return;
  }

  const pathname = normalizeRequestPathname(req.url);
  if (!pathname) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Invalid request URL" }));
    return;
  }

  // Enforce loopback Origin check on normalized mutating Gateway HTTP API & MCP calls
  const isProtectedControlPath =
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname === "/api/gateway" ||
    pathname.startsWith("/api/gateway/");
  const methodUpper = (req.method || "GET").toUpperCase();
  if (isProtectedControlPath && !["GET", "HEAD", "OPTIONS"].includes(methodUpper)) {
    if (!isAllowedLoopbackOrigin(req.headers.origin, ALLOWED_PORTS)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden origin" }));
      return;
    }
    if (req.headers.origin && pathname === "/mcp" && methodUpper === "POST") {
      const contentType = String(req.headers["content-type"] || "").toLowerCase();
      if (!contentType.startsWith("application/json")) {
        res.writeHead(415, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "MCP POST requires application/json Content-Type" }));
        return;
      }
    }
  }

  const handledByGateway = await gateway.handleHttpRequest(req, res);
  if (handledByGateway) return;

  let filePath = resolveSafeStaticPath(distDir, req.url);
  if (!filePath) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  const indexPath = join(distDir, "index.html");
  const isImmutableAsset = pathname.startsWith("/assets/");
  try {
    const entry = await loadStaticAsset(filePath, isImmutableAsset);
    if (entry) {
      sendStaticAsset(req, res, entry, pathname);
      return;
    }
  } catch {
    // Fall through to SPA index.html
  }

  try {
    const indexEntry = await loadStaticAsset(indexPath, false);
    if (indexEntry) {
      sendStaticAsset(req, res, indexEntry, "/index.html");
      return;
    }
  } catch {
    // dist/index.html missing
  }
  res.writeHead(404);
  res.end("Not found. Run `npm run build` first.");
});

// Two WebSocket surfaces sharing a single upgrade router with strict CSWSH defense:
// - /ws : backward-compatible multiplexed JSON-RPC for Codex Web SPA
// - /gw : structured seq-replay & gateway control stream
const wsBridgeServer = new WebSocketServer({ noServer: true });
const gwStreamServer = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  if (
    !isAllowedLoopbackHost(req.headers.host, ALLOWED_PORTS) ||
    !isAllowedLoopbackOrigin(req.headers.origin, ALLOWED_PORTS)
  ) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const pathname = normalizeRequestPathname(req.url);
  if (!pathname) {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  if (pathname === "/ws") {
    wsBridgeServer.handleUpgrade(req, socket, head, (ws) => {
      gateway.attachWsClient(ws);
    });
    return;
  }
  if (pathname === "/gw") {
    gwStreamServer.handleUpgrade(req, socket, head, (ws) => {
      gateway.attachGwClient(ws, req.url || "/gw");
    });
    return;
  }
  socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
  socket.destroy();
});

async function boot() {
  try {
    await gateway.start();
  } catch (err) {
    console.error(
      "[codex-gateway] Initial upstream attach failed (auto-reconnect active):",
      err instanceof Error ? err.message : String(err),
    );
  }

  server.listen(PORT, "127.0.0.1", () => {
    const summary = gateway.getStatusSummary();
    const rt = summary.runtime;
    console.log(`\n  Codex Web Gateway running at http://127.0.0.1:${PORT}`);
    console.log(
      `  Upstream kernel : ${rt?.mode || "connecting"} (${rt?.appServerVersion || "unknown"}) -> ${rt?.endpoint || "pending"}`,
    );
    if (rt?.versionSkew) {
      console.log(
        `  Version unified : attached to managed daemon ${rt.appServerVersion} (CLI is ${rt.cliVersion})`,
      );
    }
    console.log(`  Control Plane DB: ${summary.store.dbPath} (journal=${summary.store.journalMode})`);
    console.log(`\n  Press Ctrl+C to stop.\n`);
  });
}

void boot();

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\nShutting down...");
  void gateway.stop().finally(() => {
    server.close(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
