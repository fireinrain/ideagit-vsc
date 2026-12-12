export interface LogFilter {
  /** Free text. Matched against the commit message (git log --grep). */
  text?: string;
  /** Restrict to commits reachable from this ref, e.g. refs/heads/main or main. */
  branch?: string;
  author?: string;
  path?: string;
  /** ISO date or any date Git understands (git log --after). */
  since?: string;
  /** ISO date or any date Git understands (git log --before). */
  until?: string;
  hideMerges?: boolean;
  /** Treat `text` as an extended regular expression instead of a literal. */
  regex?: boolean;
  /** Revision range such as main..feature (takes precedence over branch). */
  range?: string;
  firstParent?: boolean;
  /** Commit ordering; defaults to date order. */
  order?: 'date' | 'topo';
}

export function isEmptyFilter(filter: LogFilter): boolean {
  return (
    !filter.text &&
    !filter.branch &&
    !filter.author &&
    !filter.path &&
    !filter.since &&
    !filter.until &&
    !filter.hideMerges &&
    !filter.regex &&
    !filter.range &&
    !filter.firstParent &&
    !filter.order
  );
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
  const since = read('since', 40);
  if (since) filter.since = since;
  const until = read('until', 40);
  if (until) filter.until = until;
  const range = read('range', 200);
  if (range) filter.range = range;
  if (source['hideMerges'] === true) filter.hideMerges = true;
  if (source['regex'] === true) filter.regex = true;
  if (source['firstParent'] === true) filter.firstParent = true;
  if (source['order'] === 'topo') filter.order = 'topo';
  return filter;
}
