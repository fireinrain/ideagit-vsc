import type { RepositoryId } from '../repository/repositoryId';
import type { RefKind } from '../repository/repositorySnapshot';

export interface RefDecoration {
  name: string;
  kind: RefKind;
}

export interface CommitSummary {
  repositoryId: RepositoryId;
  hash: string;
  shortHash: string;
  subject: string;
  authorName: string;
  authorEmail?: string;
  /** Unix milliseconds. */
  authorDate: number;
  /** Unix milliseconds. */
  commitDate?: number;
  parents: string[];
  refs: RefDecoration[];
}

export interface FileChangeEntry {
  path: string;
  originalPath?: string;
  status: string;
  insertions?: number;
  deletions?: number;
}

export interface CommitDetails {
  repositoryId: RepositoryId;
  hash: string;
  shortHash: string;
  message: string;
  authorName: string;
  authorEmail?: string;
  authorDate: number;
  commitDate?: number;
  parents: string[];
  refs: RefDecoration[];
  files: FileChangeEntry[];
}
