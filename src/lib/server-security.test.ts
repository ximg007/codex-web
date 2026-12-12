import { describe, it, expect } from "vitest";
import { resolve } from "node:path";
import {
  isAllowedLoopbackHost,
  isAllowedLoopbackOrigin,
  normalizeRequestPathname,
  resolveSafeStaticPath,
} from "../../server-security.mjs";

describe("server-security (CSWSH & path traversal defense)", () => {
  it("allows same-port loopback origins and absent origin, blocks cross-origin pages", () => {
    expect(isAllowedLoopbackOrigin(undefined, 5180)).toBe(true);
    expect(isAllowedLoopbackOrigin("http://127.0.0.1:5180", 5180)).toBe(true);
    expect(isAllowedLoopbackOrigin("http://localhost:5180", 5180)).toBe(true);
    expect(isAllowedLoopbackOrigin("http://[::1]:5180", 5180)).toBe(true);
    expect(isAllowedLoopbackOrigin("http://127.0.0.1:5180", [8099, 5180])).toBe(true);
    expect(isAllowedLoopbackOrigin("http://127.0.0.1:9999", [8099, 5180])).toBe(false);

    // Reject cross-origin and mismatched ports (CSWSH defense)
    expect(isAllowedLoopbackOrigin("https://evil.example", 5180)).toBe(false);
    expect(isAllowedLoopbackOrigin("http://127.0.0.1:9999", 5180)).toBe(false);
    expect(isAllowedLoopbackOrigin("null", 5180)).toBe(false);
    expect(isAllowedLoopbackOrigin("javascript:alert(1)", 5180)).toBe(false);
  });

  it("blocks path traversal including sibling prefix bypasses and strips query strings", () => {
    const distDir = resolve("/tmp/codex-web/dist");
    expect(resolveSafeStaticPath(distDir, "/assets/app.js?v=123")).toBe(
      resolve("/tmp/codex-web/dist/assets/app.js"),
    );
    expect(resolveSafeStaticPath(distDir, "/../../etc/passwd")).toBeNull();
    expect(resolveSafeStaticPath(distDir, "/../dist-evil/secret.txt")).toBeNull();
    expect(resolveSafeStaticPath(distDir, "/%2e%2e/secret")).toBeNull();
    expect(resolveSafeStaticPath(distDir, "/bad%00path")).toBeNull();
  });

  it("normalizes dot-segment paths so /./mcp and /foo/../api/gateway cannot bypass prefix guards", () => {
    expect(normalizeRequestPathname("/./mcp")).toBe("/mcp");
    expect(normalizeRequestPathname("/foo/../api/gateway/policy?x=1")).toBe("/api/gateway/policy");
    expect(normalizeRequestPathname("/./api/gateway/checkpoints/abc/restore")).toBe(
      "/api/gateway/checkpoints/abc/restore",
    );
  });

  it("validates loopback Host headers against DNS rebinding", () => {
    expect(isAllowedLoopbackHost("127.0.0.1:5180", [5180])).toBe(true);
    expect(isAllowedLoopbackHost("localhost:5180", [5180])).toBe(true);
    expect(isAllowedLoopbackHost("[::1]:5180", [5180])).toBe(true);
    expect(isAllowedLoopbackHost("evil.example:5180", [5180])).toBe(false);
    expect(isAllowedLoopbackHost("127.0.0.1:9999", [5180])).toBe(false);
    expect(isAllowedLoopbackHost("evil.example", [5180])).toBe(false);
  });
});
