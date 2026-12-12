export function isAllowedLoopbackOrigin(
  origin: string | undefined | null,
  expectedPort?: number | string | Array<number | string> | Set<number | string> | null,
): boolean;

export function isAllowedLoopbackHost(
  hostHeader: string | undefined | null,
  expectedPort?: number | string | Array<number | string> | Set<number | string> | null,
): boolean;

export function normalizeRequestPathname(rawUrl: string | undefined): string | null;

export function resolveSafeStaticPath(
  distDir: string,
  rawUrl: string | undefined,
): string | null;
