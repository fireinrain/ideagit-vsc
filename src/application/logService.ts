import type { CommitDetails, CommitSummary, FileChangeEntry, RefDecoration } from '../domain/commit/commit';
import { DagLayout } from '../domain/commit/dagLayout';
import { EMPTY_TREE_HASH } from '../domain/commit/emptyTree';
import type { LogFilter } from '../domain/commit/logFilter';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { ParsedLogEntry } from '../git/parsers/log';

export interface CommitPageResult {
  commits: CommitSummary[];
  /** DAG row per commit, aligned by index. Presentation data, not domain state. */
  dagRows: import('../domain/commit/dagLayout').DagRow[];
  offset: number;
  hasMore: boolean;
  generation: number;
  filter: LogFilter;
  reset: boolean;
}

export interface CommitSelection {
  details: CommitDetails;
  parentHash: string;
}

export interface DiffPreview {
  hash: string;
  parentHash: string;
  path: string;
  patch: string;
  binary: boolean;
  truncated: boolean;
}

interface LogSession {
  filter: LogFilter;
  offset: number;
  hasMore: boolean;
  generation: number;
  dag: DagLayout;
  controller: AbortController;
}

const MAX_PATCH_CHARS = 400_000;
const BINARY_PROBE_BYTES = 8_000;

/**
 * Git Log use cases on top of the CLI repository port. A new query aborts the
 * previous one and replaces the session; results from a replaced session are
 * dropped by identity check, so stale pages can never overwrite newer state.
 */
export class LogService {
  private readonly sessions = new Map<RepositoryId, LogSession>();
  private generationSeq = 0;

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly pageSize: number,
  ) {}

  async query(repoId: RepositoryId, filter: LogFilter): Promise<CommitPageResult | undefined> {
    this.sessions.get(repoId)?.controller.abort();
    const session: LogSession = {
      filter,
      offset: 0,
      hasMore: true,
      generation: ++this.generationSeq,
      dag: new DagLayout(),
      controller: new AbortController(),
    };
    this.sessions.set(repoId, session);
    return this.load(repoId, session, true);
  }

  async loadMore(repoId: RepositoryId): Promise<CommitPageResult | undefined> {
    const session = this.sessions.get(repoId);
    if (!session || !session.hasMore) return undefined;
    return this.load(repoId, session, false);
  }

  private async load(repoId: RepositoryId, session: LogSession, reset: boolean): Promise<CommitPageResult | undefined> {
    const entry = this.registry.get(repoId);
    if (!entry) return undefined;

    const generation = session.generation;
    const entries = await entry.git.logPage(
      session.filter,
      session.offset,
      this.pageSize,
      session.controller.signal,
    );

    // A newer query replaced this session while the Git call was running.
    if (this.sessions.get(repoId) !== session) return undefined;

    const dagRows: import('../domain/commit/dagLayout').DagRow[] = [];
    const summaries: CommitSummary[] = entries.map((commit) => {
      const parents = [...commit.parents];
      const summary: CommitSummary = {
        repositoryId: repoId,
        hash: commit.hash,
        shortHash: commit.hash.slice(0, 8),
        subject: commit.message.split('\n')[0] ?? '',
        authorName: commit.authorName,
        authorDate: commit.authorDate,
        parents,
        refs: commit.decorations.map(toDecoration),
      };
      if (commit.authorEmail) summary.authorEmail = commit.authorEmail;
      if (commit.commitDate) summary.commitDate = commit.commitDate;
      // Layout is incremental: rows for already-rendered pages never change.
      dagRows.push(session.dag.push({ hash: commit.hash, parents }));
      return summary;
    });

    session.offset += entries.length;
    session.hasMore = entries.length === this.pageSize;
    return {
      commits: summaries,
      dagRows,
      offset: session.offset,
      hasMore: session.hasMore,
      generation,
      filter: session.filter,
      reset,
    };
  }

  async selectCommit(repoId: RepositoryId, hash: string, requestedParent?: string): Promise<CommitSelection | undefined> {
    const entry = this.registry.get(repoId);
    if (!entry) return undefined;
    const commit = await entry.git.showCommit(hash);
    if (!commit) return undefined;
    const parentHash = chooseParent(commit.parents, requestedParent);
    const files = await entry.git.changedFiles(parentHash, hash);
    const details: CommitDetails = {
      repositoryId: repoId,
      hash: commit.hash,
      shortHash: commit.hash.slice(0, 8),
      message: commit.message,
      authorName: commit.authorName,
      authorDate: commit.authorDate,
      parents: [...commit.parents],
      refs: commit.decorations.map(toDecoration),
      files: files.sort((a, b) => a.path.localeCompare(b.path)),
    };
    if (commit.authorEmail) details.authorEmail = commit.authorEmail;
    if (commit.commitDate) details.commitDate = commit.commitDate;
    return { details, parentHash };
  }

  async getDiff(repoId: RepositoryId, hash: string, parentHash: string, filePath: string): Promise<DiffPreview | undefined> {
    const resolved = await this.resolveFile(repoId, hash, parentHash, filePath);
    if (!resolved) return undefined;

    const entry = this.registry.get(resolved.repoId);
    if (!entry) return undefined;

    const patch = await entry.git.diffPatch(resolved.parentHash, hash, resolved.newPath);
    const content = await entry.git.showFile(hash, resolved.newPath).catch(() => undefined);
    const binary = content !== undefined && content.subarray(0, BINARY_PROBE_BYTES).includes(0);
    const truncated = patch.length > MAX_PATCH_CHARS;
    return {
      hash,
      parentHash: resolved.parentHash,
      path: resolved.newPath,
      patch: truncated ? patch.slice(0, MAX_PATCH_CHARS) : patch,
      binary,
      truncated,
    };
  }

  /**
   * Validates that `filePath` is one of the changed paths of `hash` against
   * `parentHash` and resolves both sides. The webview can never ask to diff an
   * arbitrary path.
   */
  async resolveFile(
    repoId: RepositoryId,
    hash: string,
    parentHash: string,
    filePath: string,
  ): Promise<{ repoId: RepositoryId; parentHash: string; newPath: string; oldPath: string } | undefined> {
    const entry = this.registry.get(repoId);
    if (!entry) return undefined;
    const commit = await entry.git.showCommit(hash);
    if (!commit) return undefined;
    const parent = chooseParent(commit.parents, parentHash);
    const changes = await entry.git.changedFiles(parent, hash);
    const match = changes.find((change) => change.path === filePath || change.originalPath === filePath);
    if (!match) return undefined;
    return {
      repoId,
      parentHash: parent,
      newPath: match.path,
      oldPath: match.originalPath ?? match.path,
    };
  }
}

function chooseParent(parents: readonly string[], requested?: string): string {
  if (parents.length === 0) return EMPTY_TREE_HASH;
  if (requested && parents.includes(requested)) return requested;
  return parents[0] as string;
}

/**
 * Maps a raw `%D` decoration to a UI badge. This is display metadata only;
 * branch identity for filtering comes from `for-each-ref`.
 */
function toDecoration(raw: string): RefDecoration {
  if (raw.startsWith('tag: ')) return { name: raw.slice(5), kind: 'tag' };
  if (raw.startsWith('HEAD -> ')) return { name: `HEAD → ${raw.slice(8)}`, kind: 'head' };
  if (raw === 'HEAD') return { name: 'HEAD', kind: 'head' };
  if (raw.includes('/')) return { name: raw, kind: 'remote' };
  return { name: raw, kind: 'branch' };
}

export type { FileChangeEntry, ParsedLogEntry };
