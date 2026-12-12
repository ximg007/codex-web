export function isAllowedLoopbackOrigin(
  origin: string | undefined | null,
  expectedPort?: number | string | Array<number | string> | Set<number | string> | null,
): boolean;

export function resolveSafeStaticPath(
  distDir: string,
  rawUrl: string | undefined,
): string | null;
