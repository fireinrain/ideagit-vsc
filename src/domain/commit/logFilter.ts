export interface LogFilter {
  /** Free text. Phase 1: matched against the commit message (git log --grep). */
  text?: string;
  /** Restrict to commits reachable from this ref, e.g. refs/heads/main or main. */
  branch?: string;
  author?: string;
  path?: string;
  hideMerges?: boolean;
}

export function isEmptyFilter(filter: LogFilter): boolean {
  return !filter.text && !filter.branch && !filter.author && !filter.path && !filter.hideMerges;
}

/**
 * Normalizes untrusted filter input coming from the webview. Only known keys
 * survive and every value is trimmed and length-limited.
 */
export function normalizeLogFilter(input: unknown): LogFilter {
  const source = (input ?? {}) as Record<string, unknown>;
  const read = (key: string, max: number): string | undefined => {
    const value = source[key];
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.slice(0, max) : undefined;
  };
  const filter: LogFilter = {};
  const text = read('text', 200);
  if (text) filter.text = text;
  const branch = read('branch', 200);
  if (branch) filter.branch = branch;
  const author = read('author', 100);
  if (author) filter.author = author;
  const path = read('path', 500);
  if (path) filter.path = path;
  if (source['hideMerges'] === true) filter.hideMerges = true;
  return filter;
}
