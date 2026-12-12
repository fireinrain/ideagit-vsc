import type { RepositoryId } from '../repository/repositoryId';

export type RefKind = 'head' | 'branch' | 'remote' | 'tag' | 'other';

export interface RefSummary {
  /** Full ref name, e.g. refs/heads/main or refs/remotes/origin/main. */
  name: string;
  /** Short display name, e.g. main or origin/main. */
  shortName: string;
  kind: RefKind;
  commit?: string;
  remote?: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
}

export interface RepositorySnapshot {
  repoId: RepositoryId;
  /** Monotonic per repository. Async results from older generations are dropped. */
  generation: number;
  collectedAt: number;
  rootPath: string;
  gitDir: string;
  commonGitDir: string;
  kind: 'main' | 'linked-worktree' | 'submodule';
  head: import('../repository/headState').HeadState | { kind: 'unknown' };
  refs: RefSummary[];
  remotes: string[];
  worktrees: {
    path: string;
    ref: string;
    main: boolean;
    detached: boolean;
    locked: boolean;
    prunable: boolean;
  }[];
  operation: import('../operation/operationState').OperationState;
  changes: {
    index: number;
    workingTree: number;
    untracked: number;
    merge: number;
  };
}
