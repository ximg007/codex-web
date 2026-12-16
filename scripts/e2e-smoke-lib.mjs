import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CORE_SMOKE_ROUTES = Object.freeze([
  {
    path: "/chat",
    expectedText: [],
    expectedSelectors: ["main", "textarea"],
  },
  {
    // /automation redirects here; the sidebar 自动化 disclosure is expanded on every /automation/* route
    path: "/automation/triggers",
    expectedText: ["全部配置"],
    expectedSelectors: ["main", 'nav[aria-label="配置分区"]', "aside button[aria-expanded]"],
  },
  {
    path: "/automation/bots",
    expectedText: ["机器人"],
    expectedSelectors: ["main", "main h1", "aside button[aria-expanded]"],
  },
  {
    path: "/memory",
    expectedText: ["记忆与进化"],
    expectedSelectors: ["main"],
  },
  {
    path: "/ops",
    expectedText: ["观测与守卫"],
    expectedSelectors: ["main"],
  },
  {
    path: "/tools",
    expectedText: ["工具、技能与配额"],
    expectedSelectors: ["main"],
  },
  {
    path: "/config",
    expectedText: ["配置管理", "账号用量统计", "实验特性开关", "内核引擎切换"],
    expectedSelectors: ["main"],
  },
]);

export const FORBIDDEN_TOP_NAV_PATHS = Object.freeze(["/sessions"]);

export const DEFAULT_VIEWPORTS = Object.freeze([
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
]);

export function parseSmokeArgs(argv = [], env = process.env) {
  let baseUrl = env?.CODEX_WEB_URL || "http://127.0.0.1:5180";
  let timeoutMs = 15000;
  let desktopOnly = false;
  let mobileOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base-url" && argv[i + 1]) {
      baseUrl = argv[++i];
    } else if (arg.startsWith("--base-url=")) {
      baseUrl = arg.slice("--base-url=".length);
    } else if (arg === "--timeout-ms" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
    } else if (arg.startsWith("--timeout-ms=")) {
      const parsed = Number.parseInt(arg.slice("--timeout-ms=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
    } else if (arg === "--desktop-only") {
      desktopOnly = true;
    } else if (arg === "--mobile-only") {
      mobileOnly = true;
    }
  }

  baseUrl = baseUrl.replace(/\/+$/, "");
  let viewports = [...DEFAULT_VIEWPORTS];
  if (desktopOnly && !mobileOnly) {
    viewports = DEFAULT_VIEWPORTS.filter((v) => v.name === "desktop");
  } else if (mobileOnly && !desktopOnly) {
    viewports = DEFAULT_VIEWPORTS.filter((v) => v.name === "mobile");
  }

  return { baseUrl, timeoutMs, viewports };
}

export function resolveChromiumExecutable({
  env = process.env,
  existsSyncImpl = existsSync,
  readdirSyncImpl = readdirSync,
  homeDir = homedir(),
  platform = process.platform,
} = {}) {
  const envPath = env?.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envPath && existsSyncImpl(envPath)) {
    return envPath;
  }

  const cacheRoots = [
    join(homeDir, "Library", "Caches", "ms-playwright"),
    join(homeDir, ".cache", "ms-playwright"),
  ];
  for (const root of cacheRoots) {
    if (!existsSyncImpl(root)) continue;
    let entries;
    try {
      entries = readdirSyncImpl(root);
    } catch {
      entries = [];
    }
    const headlessDirs = entries
      .filter((name) => name.startsWith("chromium_headless_shell-"))
      .sort()
      .reverse();
    for (const dir of headlessDirs) {
      const candidates = [
        join(root, dir, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
        join(root, dir, "chrome-headless-shell-mac-x64", "chrome-headless-shell"),
        join(root, dir, "chrome-linux", "headless_shell"),
        join(root, dir, "chrome-headless-shell-linux64", "chrome-headless-shell"),
      ];
      for (const candidate of candidates) {
        if (existsSyncImpl(candidate)) return candidate;
      }
    }
    const fullDirs = entries
      .filter((name) => name.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const dir of fullDirs) {
      const candidates = [
        join(root, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
        join(root, dir, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        join(root, dir, "chrome-linux", "chrome"),
      ];
      for (const candidate of candidates) {
        if (existsSyncImpl(candidate)) return candidate;
      }
    }
  }

  const systemCandidates =
    platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : [
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
        ];

  for (const candidate of systemCandidates) {
    if (existsSyncImpl(candidate)) return candidate;
  }

  return null;
}

export function evaluateSmokeRouteResult({
  path,
  viewport,
  consoleErrors = [],
  pageErrors = [],
  serverErrors = [],
  missingText = [],
  missingSelectors = [],
  forbiddenNavLinks = [],
  scrollWidth = 0,
  innerWidth = 0,
}) {
  const failures = [];
  if (consoleErrors.length > 0) {
    failures.push(`console.error (${consoleErrors.length}): ${consoleErrors[0]}`);
  }
  if (pageErrors.length > 0) {
    failures.push(`pageerror (${pageErrors.length}): ${pageErrors[0]}`);
  }
  if (serverErrors.length > 0) {
    failures.push(`HTTP >=500 (${serverErrors.length}): ${serverErrors[0]}`);
  }
  if (missingText.length > 0) {
    failures.push(`missing expected text: ${missingText.join(", ")}`);
  }
  if (missingSelectors.length > 0) {
    failures.push(`missing expected selectors: ${missingSelectors.join(", ")}`);
  }
  if (forbiddenNavLinks.length > 0) {
    failures.push(`forbidden top-nav links present: ${forbiddenNavLinks.join(", ")}`);
  }
  if (innerWidth > 0 && scrollWidth > innerWidth + 1) {
    failures.push(`horizontal overflow: scrollWidth=${scrollWidth} > innerWidth=${innerWidth}`);
  }

  return {
    path,
    viewport,
    passed: failures.length === 0,
    failures,
  };
}
