import type { ChangeKind, FileChange } from './fileChange';

export type ChangeGroupId = 'staged' | 'unstaged' | 'untracked' | 'conflicted';

export interface GroupedChange {
  group: ChangeGroupId;
  /** Current path relative to the repository root (POSIX separators). */
  path: string;
  /** Previous path for renames/copies. */
  originalPath?: string;
  /** Single-letter status used by the UI badge (M/A/D/R/C/T/U/?). */
  status: string;
}

export interface ChangeGroups {
  staged: GroupedChange[];
  unstaged: GroupedChange[];
  untracked: GroupedChange[];
  conflicted: GroupedChange[];
}

const KIND_TO_LETTER: Record<ChangeKind, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  'type-changed': 'T',
  untracked: '?',
  ignored: '!',
  conflicted: 'U',
};

export function changeKindLetter(kind: ChangeKind | null): string {
  return kind ? KIND_TO_LETTER[kind] : '';
}

/**
 * Splits `git status` entries into the IDEA-style commit groups.
 * A file can be both staged and unstaged; it then appears in both groups.
 * Conflicted files are only listed as conflicts (their index has no stage 0).
 * Ignored files are never listed.
 */
export function groupChanges(changes: readonly FileChange[]): ChangeGroups {
  const groups: ChangeGroups = { staged: [], unstaged: [], untracked: [], conflicted: [] };

  for (const change of changes) {
    if (change.ignored) continue;
    if (change.conflicted) {
      groups.conflicted.push(toGrouped('conflicted', change, 'U'));
      continue;
    }
    if (change.untracked) {
      groups.untracked.push(toGrouped('untracked', change, '?'));
      continue;
    }
    if (change.indexStatus) {
      groups.staged.push(toGrouped('staged', change, KIND_TO_LETTER[change.indexStatus]));
    }
    if (change.worktreeStatus) {
      groups.unstaged.push(toGrouped('unstaged', change, KIND_TO_LETTER[change.worktreeStatus]));
    }
  }

  for (const list of Object.values(groups)) {
    list.sort((a: GroupedChange, b: GroupedChange) => a.path.localeCompare(b.path));
  }
  return groups;
}

function toGrouped(group: ChangeGroupId, change: FileChange, status: string): GroupedChange {
  const item: GroupedChange = { group, path: change.path, status };
  if (change.originalPath) item.originalPath = change.originalPath;
  return item;
}
