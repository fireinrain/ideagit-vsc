export interface UpstreamTarget {
  remote: string;
  branch: string;
}

/**
 * Splits a Git upstream short name (e.g. "origin/feature/x") into remote and
 * branch. The branch keeps any extra slashes.
 */
export function parseUpstream(upstream: string | undefined): UpstreamTarget | undefined {
  if (!upstream) return undefined;
  const slash = upstream.indexOf('/');
  if (slash <= 0 || slash === upstream.length - 1) return undefined;
  return { remote: upstream.slice(0, slash), branch: upstream.slice(slash + 1) };
}
