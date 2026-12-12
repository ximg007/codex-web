export interface SmokeRouteSpec {
  readonly path: string;
  readonly expectedText: readonly string[];
  readonly expectedSelectors: readonly string[];
}

export interface SmokeViewportSpec {
  readonly name: string;
  readonly width: number;
  readonly height: number;
}

export const CORE_SMOKE_ROUTES: readonly SmokeRouteSpec[];
export const FORBIDDEN_TOP_NAV_PATHS: readonly string[];
export const DEFAULT_VIEWPORTS: readonly SmokeViewportSpec[];

export function parseSmokeArgs(
  argv?: string[],
  env?: Record<string, string | undefined>,
): {
  baseUrl: string;
  timeoutMs: number;
  viewports: SmokeViewportSpec[];
};

export function resolveChromiumExecutable(options?: {
  env?: Record<string, string | undefined>;
  existsSyncImpl?: (path: string) => boolean;
  readdirSyncImpl?: (path: string) => string[];
  homeDir?: string;
  platform?: string;
}): string | null;

export function evaluateSmokeRouteResult(input: {
  path: string;
  viewport: string;
  consoleErrors?: string[];
  pageErrors?: string[];
  serverErrors?: string[];
  missingText?: string[];
  missingSelectors?: string[];
  forbiddenNavLinks?: string[];
  scrollWidth?: number;
  innerWidth?: number;
}): {
  path: string;
  viewport: string;
  passed: boolean;
  failures: string[];
};
