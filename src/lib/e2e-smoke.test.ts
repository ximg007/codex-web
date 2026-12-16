import { describe, it, expect } from "vitest";
import {
  CORE_SMOKE_ROUTES,
  FORBIDDEN_TOP_NAV_PATHS,
  parseSmokeArgs,
  resolveChromiumExecutable,
  evaluateSmokeRouteResult,
} from "../../scripts/e2e-smoke-lib.mjs";

describe("P18 Playwright E2E Smoke suite specification & helpers", () => {
  it("covers all core routes (automation split into 全部配置 / 机器人) and forbids /sessions in top navigation", () => {
    expect(CORE_SMOKE_ROUTES.map((r) => r.path)).toEqual([
      "/chat",
      "/automation/triggers",
      "/automation/bots",
      "/memory",
      "/ops",
      "/tools",
      "/config",
    ]);
    expect(FORBIDDEN_TOP_NAV_PATHS).toContain("/sessions");
    const triggers = CORE_SMOKE_ROUTES.find((r) => r.path === "/automation/triggers");
    expect(triggers?.expectedText).toEqual(expect.arrayContaining(["全部配置"]));
    expect(triggers?.expectedSelectors).toEqual(expect.arrayContaining(['nav[aria-label="配置分区"]']));
    const bots = CORE_SMOKE_ROUTES.find((r) => r.path === "/automation/bots");
    expect(bots?.expectedSelectors).toEqual(expect.arrayContaining(["main h1"]));
    expect(bots?.expectedText).toEqual(expect.arrayContaining(["机器人"]));
    // the sidebar disclosure for 自动化 must be present on every automation route
    for (const r of [triggers, bots]) expect(r?.expectedSelectors).toEqual(expect.arrayContaining(["aside button[aria-expanded]"]));
    expect(CORE_SMOKE_ROUTES.some((r) => r.expectedText.includes("自动化中心"))).toBe(false);
    const configRoute = CORE_SMOKE_ROUTES.find((r) => r.path === "/config");
    expect(configRoute?.expectedText).toEqual(
      expect.arrayContaining(["配置管理", "账号用量统计", "实验特性开关", "内核引擎切换"]),
    );
  });

  it("parses CLI flags and environment defaults cleanly", () => {
    const defaults = parseSmokeArgs([], {});
    expect(defaults.baseUrl).toBe("http://127.0.0.1:5180");
    expect(defaults.timeoutMs).toBe(15000);
    expect(defaults.viewports).toHaveLength(2);

    const custom = parseSmokeArgs(
      ["--base-url", "http://127.0.0.1:6180/", "--timeout-ms", "20000", "--desktop-only"],
      {},
    );
    expect(custom.baseUrl).toBe("http://127.0.0.1:6180");
    expect(custom.timeoutMs).toBe(20000);
    expect(custom.viewports).toHaveLength(1);
    expect(custom.viewports[0].name).toBe("desktop");
  });

  it("resolves Chromium executable from env override, Playwright cache, or system Chrome", () => {
    const fromEnv = resolveChromiumExecutable({
      env: { PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: "/custom/chrome" },
      existsSyncImpl: (p) => p === "/custom/chrome",
      readdirSyncImpl: () => [],
      homeDir: "/Users/test",
      platform: "darwin",
    });
    expect(fromEnv).toBe("/custom/chrome");

    const fromSystem = resolveChromiumExecutable({
      env: {},
      existsSyncImpl: (p) => p === "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      readdirSyncImpl: () => [],
      homeDir: "/Users/test",
      platform: "darwin",
    });
    expect(fromSystem).toBe("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  });

  it("flags console errors, page errors, HTTP 5xx, overflow, missing landmarks, and forbidden nav links", () => {
    const ok = evaluateSmokeRouteResult({
      path: "/config",
      viewport: "desktop",
      consoleErrors: [],
      pageErrors: [],
      serverErrors: [],
      missingText: [],
      forbiddenNavLinks: [],
      scrollWidth: 1440,
      innerWidth: 1440,
    });
    expect(ok.passed).toBe(true);
    expect(ok.failures).toEqual([]);

    const bad = evaluateSmokeRouteResult({
      path: "/config",
      viewport: "mobile",
      consoleErrors: ["Uncaught TypeError"],
      pageErrors: ["boom"],
      serverErrors: ["500 /api/gateway/engine"],
      missingText: ["内核引擎切换"],
      forbiddenNavLinks: ["/sessions"],
      scrollWidth: 430,
      innerWidth: 390,
    });
    expect(bad.passed).toBe(false);
    expect(bad.failures.length).toBe(6);
  });
});
