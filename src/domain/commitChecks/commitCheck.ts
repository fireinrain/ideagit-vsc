import type { RepositoryId } from '../repository/repositoryId';
import type { ChangeGroups } from '../status/changeGroups';

export interface CommitCheckContext {
  repoId: RepositoryId;
  /** Raw commit message as typed by the user. */
  message: string;
  groups: ChangeGroups;
  /** Amending the last commit allows a message-only change. */
  amend: boolean;
}

export type CommitCheckSeverity = 'success' | 'warning' | 'failure';

export interface CommitCheckResult {
  providerId: string;
  providerLabel: string;
  severity: CommitCheckSeverity;
  title: string;
  details?: string;
}

/**
 * Pluggable commit check. Language tooling (ESLint, gofmt, ...) can register
 * its own provider through the extension API; the core only ships a
 * Git-index-based check.
 */
export interface CommitCheckProvider {
  /** Stable unique id. */
  id: string;
  label: string;
  isEnabled?(): boolean;
  run(context: CommitCheckContext): CommitCheckResult[] | Promise<CommitCheckResult[]>;
}
