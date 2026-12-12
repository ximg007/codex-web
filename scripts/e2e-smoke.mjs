#!/usr/bin/env node
/**
 * Codex Web P18 Playwright E2E Smoke Suite
 *
 * Verifies all 6 core routes (/chat, /automation, /memory, /ops, /tools, /config)
 * across desktop (1440x900) and mobile (390x844) viewports:
 * - Page rendering & expected UI landmarks
 * - Zero uncaught page errors & zero console.error logs
 * - Zero HTTP >= 500 responses
 * - Zero horizontal overflow
 * - Top navigation does not contain removed /sessions entry
 *
 * Usage:
 *   npm run test:e2e:smoke
 *   node scripts/e2e-smoke.mjs --base-url http://127.0.0.1:5180 [--desktop-only] [--mobile-only]
 */
import { chromium } from "playwright-core";
import {
  CORE_SMOKE_ROUTES,
  FORBIDDEN_TOP_NAV_PATHS,
  parseSmokeArgs,
  resolveChromiumExecutable,
  evaluateSmokeRouteResult,
} from "./e2e-smoke-lib.mjs";

async function checkRoute(context, baseUrl, route, viewport, timeoutMs) {
  const page = await context.newPage();
  page.setDefaultTimeout(timeoutMs);

  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err instanceof Error ? err.message : String(err));
  });
  page.on("response", (resp) => {
    if (resp.status() >= 500) {
      serverErrors.push(`${resp.status()} ${resp.url()}`);
    }
  });

  try {
    const url = `${baseUrl}${route.path}`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });

    for (const selector of route.expectedSelectors) {
      await page.waitForSelector(selector, { state: "visible", timeout: timeoutMs }).catch(() => null);
    }
    for (const text of route.expectedText) {
      await page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: timeoutMs }).catch(() => null);
    }
    // Settle brief async network/UI updates
    await page.waitForTimeout(350);

    const missingSelectors = [];
    for (const selector of route.expectedSelectors) {
      const count = await page.locator(selector).count();
      if (count === 0) missingSelectors.push(selector);
    }

    const bodyText = await page.locator("body").innerText();
    const missingText = route.expectedText.filter((text) => !bodyText.includes(text));

    const navHrefs = await page.evaluate(() =>
      Array.from(document.querySelectorAll("aside nav a[href]")).map((el) => el.getAttribute("href") || ""),
    );
    const forbiddenNavLinks = FORBIDDEN_TOP_NAV_PATHS.filter((forbidden) =>
      navHrefs.some((href) => href === forbidden || href.startsWith(`${forbidden}?`)),
    );

    const { scrollWidth, innerWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));

    return evaluateSmokeRouteResult({
      path: route.path,
      viewport: viewport.name,
      consoleErrors,
      pageErrors,
      serverErrors,
      missingText,
      missingSelectors,
      forbiddenNavLinks,
      scrollWidth,
      innerWidth,
    });
  } finally {
    await page.close();
  }
}

async function main() {
  const { baseUrl, timeoutMs, viewports } = parseSmokeArgs(process.argv.slice(2), process.env);

  // Pre-flight check that gateway server is reachable
  const healthResp = await fetch(`${baseUrl}/healthz`).catch((err) => {
    throw new Error(`Cannot reach Codex Web gateway at ${baseUrl}/healthz: ${err.message}`);
  });
  if (!healthResp.ok) {
    throw new Error(`Gateway health check returned HTTP ${healthResp.status} at ${baseUrl}/healthz`);
  }

  const executablePath = resolveChromiumExecutable();
  const launchOptions = {
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  };

  console.log(`[e2e:smoke] Target: ${baseUrl}`);
  console.log(`[e2e:smoke] Browser: ${executablePath ?? "playwright default"}`);

  const browser = await chromium.launch(launchOptions);
  const results = [];

  try {
    for (const viewport of viewports) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });
      try {
        for (const route of CORE_SMOKE_ROUTES) {
          const result = await checkRoute(context, baseUrl, route, viewport, timeoutMs);
          results.push(result);
          const badge = result.passed ? "PASS" : "FAIL";
          console.log(
            `[e2e:smoke] ${badge} [${viewport.name} ${viewport.width}x${viewport.height}] ${route.path}${
              result.failures.length > 0 ? ` -> ${result.failures.join(" | ")}` : ""
            }`,
          );
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.passed);
  console.log(
    `[e2e:smoke] Summary: ${results.length - failed.length}/${results.length} route checks passed.`,
  );
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[e2e:smoke] Fatal error:`, err instanceof Error ? err.message : String(err));
  process.exit(1);
});
