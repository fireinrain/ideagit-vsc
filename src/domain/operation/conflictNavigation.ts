/**
 * Advances a conflict cursor with wrap-around.
 * `current` is -1 when nothing was visited yet.
 */
export function nextConflictIndex(current: number, total: number, direction: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return direction === 1 ? 0 : total - 1;
  return (current + direction + total) % total;
}
