import { resolve, sep } from "node:path";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * Validates a WebSocket Origin header against Cross-Site WebSocket Hijacking (CSWSH).
 * - Absent Origin (non-browser CLI/local probes) is allowed.
 * - Browser Origin must be http(s) on loopback (127.0.0.1 / localhost / ::1)
 *   and match expectedPort when provided.
 */
export function isAllowedLoopbackOrigin(origin, expectedPort) {
  if (origin === undefined || origin === null || origin === "") {
    return true;
  }
  if (typeof origin !== "string") {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return false;
  }
  if (expectedPort !== undefined && expectedPort !== null) {
    const originPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    if (Array.isArray(expectedPort) || expectedPort instanceof Set) {
      const allowed = new Set(Array.from(expectedPort, (port) => String(port)));
      if (!allowed.has(String(originPort))) {
        return false;
      }
    } else if (String(originPort) !== String(expectedPort)) {
      return false;
    }
  }
  return true;
}

/**
 * Safely resolves a static asset path under distDir, stripping query/hash and
 * blocking directory traversal including sibling prefix bypasses (e.g. dist-evil).
 */
export function resolveSafeStaticPath(distDir, rawUrl) {
  const root = resolve(distDir);
  const rawPath = String(rawUrl || "/").split(/[?#]/)[0] || "/";
  let pathname;
  try {
    pathname = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (pathname.includes("\0") || pathname.includes("\\")) {
    return null;
  }
  const segments = pathname.split("/");
  if (segments.some((seg) => seg === "..")) {
    return null;
  }
  const relative = pathname.replace(/^\/+/, "");
  const candidate = resolve(root, relative);
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    return null;
  }
  return candidate;
}
