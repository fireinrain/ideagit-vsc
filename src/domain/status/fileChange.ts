/**
 * File-level status. Index and working-tree changes are tracked separately on
 * purpose: `modified: boolean` cannot express "staged modification plus an
 * unstaged edit" and it loses rename information.
 */
export type ChangeKind =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'type-changed'
  | 'untracked'
  | 'ignored'
  | 'conflicted';

export interface FileChange {
  /** Path relative to the repository root, always POSIX separators. */
  path: string;
  /** Previous path for renames/copies. */
  originalPath?: string;
  /** HEAD -> index status (porcelain X column). */
  indexStatus: ChangeKind | null;
  /** index -> working tree status (porcelain Y column). */
  worktreeStatus: ChangeKind | null;
  untracked: boolean;
  ignored: boolean;
  conflicted: boolean;
}
