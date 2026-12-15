/**
 * Advances a conflict cursor with wrap-around.
 * `current` is -1 when nothing was visited yet.
 */
export function nextConflictIndex(current: number, total: number, direction: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return direction === 1 ? 0 : total - 1;
  return (current + direction + total) % total;
}

/** Short human-readable list of conflicted paths, e.g. "a.ts, b.ts, c.ts, …". */
export function summarizeConflictPaths(paths: readonly string[], max = 3): string {
  if (paths.length === 0) return '';
  const shown = paths.slice(0, max).join(', ');
  return paths.length > max ? `${shown}, …` : shown;
}
