export interface WorktreeListEntry {
  path: string;
  head?: string;
  branch?: string;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

/**
 * `git worktree list --porcelain` is a line oriented format:
 *
 *   worktree <path>
 *   HEAD <oid>
 *   branch refs/heads/main | detached
 *   bare | locked [reason] | prunable [reason]
 *   <blank line>
 *
 * Paths containing newlines are not representable in this format; that is a
 * documented Git format limitation.
 */
export function parseWorktreeList(input: string): WorktreeListEntry[] {
  const entries: WorktreeListEntry[] = [];
  let current: WorktreeListEntry | undefined;

  const push = (): void => {
    if (current) entries.push(current);
    current = undefined;
  };

  for (const line of input.split('\n')) {
    if (line === '') {
      push();
      continue;
    }
    if (line.startsWith('worktree ')) {
      push();
      current = {
        path: line.slice('worktree '.length),
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('HEAD ')) current.head = line.slice('HEAD '.length);
    else if (line.startsWith('branch ')) current.branch = line.slice('branch '.length);
    else if (line === 'bare') current.bare = true;
    else if (line === 'detached') current.detached = true;
    else if (line === 'locked' || line.startsWith('locked ')) current.locked = true;
    else if (line === 'prunable' || line.startsWith('prunable ')) current.prunable = true;
  }
  push();
  return entries;
}
