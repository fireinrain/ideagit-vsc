import * as vscode from 'vscode';
import type { PorcelainStatus } from '../git/parsers/porcelainV2';
import type { ParsedRef } from '../git/parsers/forEachRef';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositorySnapshot, RefSummary } from '../domain/repository/repositorySnapshot';
import type { HeadState } from '../domain/repository/headState';
import { RepositoryRegistry, type RegisteredRepository } from './repositoryRegistry';
import type { Logger } from '../common/logger';
import { shouldIgnoreGitPath } from '../git/watchFilter';

const REFRESH_DEBOUNCE_MS = 500;

/**
 * Builds immutable RepositorySnapshots with a per-repository generation.
 * Change signals come from watchers on Git metadata plus VS Code editor
 * events; stale async results are dropped by request sequence.
 */
export class RefreshCoordinator implements vscode.Disposable {
  private readonly snapshots = new Map<RepositoryId, RepositorySnapshot>();
  private readonly generations = new Map<RepositoryId, number>();
  private readonly requestSeq = new Map<RepositoryId, number>();
  private readonly timers = new Map<RepositoryId, ReturnType<typeof setTimeout>>();
  private readonly watchers = new Map<RepositoryId, vscode.Disposable[]>();
  private readonly signatures = new Map<RepositoryId, string>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly _onDidSnapshot = new vscode.EventEmitter<RepositorySnapshot>();
  readonly onDidSnapshot = this._onDidSnapshot.event;

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly logger: Logger,
  ) {
    this.disposables.push(this.registry.onDidChange(() => this.syncWatchers()));
    this.syncWatchers();
  }

  getSnapshot(repoId: RepositoryId): RepositorySnapshot | undefined {
    return this.snapshots.get(repoId);
  }

  /** Debounced refresh, used for filesystem/editor events. */
  requestRefresh(repoId: RepositoryId): void {
    const existing = this.timers.get(repoId);
    if (existing) clearTimeout(existing);
    this.timers.set(
      repoId,
      setTimeout(() => {
        this.timers.delete(repoId);
        void this.refresh(repoId);
      }, REFRESH_DEBOUNCE_MS),
    );
  }

  private syncWatchers(): void {
    const alive = new Set(this.registry.all().map((entry) => entry.identity.repoId));
    for (const [repoId, disposables] of this.watchers) {
      if (!alive.has(repoId)) {
        for (const disposable of disposables) disposable.dispose();
        this.watchers.delete(repoId);
        this.snapshots.delete(repoId);
        this.signatures.delete(repoId);
      }
    }
    for (const entry of this.registry.all()) {
      const repoId = entry.identity.repoId;
      if (this.watchers.has(repoId)) continue;
      // Watch Git metadata so external Git clients and terminals are noticed.
      // Events for internal data (objects/logs/locks/...) are dropped: our own
      // Git commands write them and would otherwise refresh in a loop.
      const dirs = [...new Set([entry.identity.gitDir, entry.identity.commonGitDir])];
      const disposables: vscode.Disposable[] = [];
      for (const dir of dirs) {
        const watcher = vscode.workspace.createFileSystemWatcher(
          new vscode.RelativePattern(vscode.Uri.file(dir), '**'),
        );
        const onChange = (uri: vscode.Uri): void => {
          if (shouldIgnoreGitPath(dir, uri.fsPath)) return;
          this.requestRefresh(repoId);
        };
        disposables.push(
          watcher,
          watcher.onDidChange(onChange),
          watcher.onDidCreate(onChange),
          watcher.onDidDelete(onChange),
        );
      }
      this.watchers.set(repoId, disposables);
      this.requestRefresh(repoId);
    }
  }

  async refresh(repoId: RepositoryId): Promise<RepositorySnapshot | undefined> {
    const entry = this.registry.get(repoId);
    if (!entry) return undefined;
    const seq = (this.requestSeq.get(repoId) ?? 0) + 1;
    this.requestSeq.set(repoId, seq);
    try {
      const snapshot = await this.collect(entry);
      if (this.requestSeq.get(repoId) !== seq) return undefined;

      const signature = snapshotSignature(snapshot);
      const previous = this.snapshots.get(repoId);
      if (previous && this.signatures.get(repoId) === signature) {
        // Nothing observable changed: do not wake every view.
        return previous;
      }
      this.signatures.set(repoId, signature);

      const generation = (this.generations.get(repoId) ?? 0) + 1;
      this.generations.set(repoId, generation);
      const result: RepositorySnapshot = { ...snapshot, generation };
      this.snapshots.set(repoId, result);
      this._onDidSnapshot.fire(result);
      return result;
    } catch (error) {
      this.logger.error(`Failed to refresh snapshot for ${repoId}`, error);
      return undefined;
    }
  }

  private async collect(entry: RegisteredRepository): Promise<Omit<RepositorySnapshot, 'generation'>> {
    const [status, refs, remotes, worktrees] = await Promise.all([
      entry.git.status(),
      entry.git.refs(),
      entry.git.remotes(),
      entry.git.worktrees(),
    ]);
    const operation = await entry.git.operationState(status);
    return {
      repoId: entry.identity.repoId,
      collectedAt: Date.now(),
      rootPath: entry.identity.rootPath,
      gitDir: entry.identity.gitDir,
      commonGitDir: entry.identity.commonGitDir,
      kind: entry.identity.kind,
      head: mapHead(status),
      refs: mapRefs(refs, status),
      remotes,
      worktrees: worktrees.map((worktree, index) => ({
        path: worktree.path,
        ref: worktree.branch ?? worktree.head ?? '',
        main: index === 0,
        detached: worktree.detached,
        locked: worktree.locked,
        prunable: worktree.prunable,
      })),
      operation,
      changes: {
        index: status.changes.filter((change) => change.indexStatus !== null).length,
        workingTree: status.changes.filter(
          (change) => change.worktreeStatus !== null && !change.untracked && !change.ignored,
        ).length,
        untracked: status.changes.filter((change) => change.untracked).length,
        merge: status.changes.filter((change) => change.conflicted).length,
      },
    };
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    for (const disposables of this.watchers.values()) {
      for (const disposable of disposables) disposable.dispose();
    }
    for (const disposable of this.disposables) disposable.dispose();
    this._onDidSnapshot.dispose();
  }
}

/** Stable content signature used to suppress no-op snapshot broadcasts. */
export function snapshotSignature(snapshot: Omit<RepositorySnapshot, 'generation'>): string {
  return JSON.stringify({
    rootPath: snapshot.rootPath,
    gitDir: snapshot.gitDir,
    commonGitDir: snapshot.commonGitDir,
    kind: snapshot.kind,
    head: snapshot.head,
    refs: snapshot.refs,
    remotes: snapshot.remotes,
    worktrees: snapshot.worktrees,
    operation: snapshot.operation,
    changes: snapshot.changes,
  });
}

export function mapHead(status: PorcelainStatus): HeadState | { kind: 'unknown' } {
  const branch = status.branch.head;
  const oid = status.branch.oid;
  if (!branch) return { kind: 'unknown' };
  if (branch === '(detached)') {
    return oid && oid !== '(initial)' ? { kind: 'detached', commit: oid } : { kind: 'unknown' };
  }
  if (!oid || oid === '(initial)') return { kind: 'unborn', branchName: branch };
  return { kind: 'attached', branchName: branch, commit: oid };
}

function mapRefs(refs: ParsedRef[], status: PorcelainStatus): RefSummary[] {
  const current = status.branch.head;
  return refs
    .filter((ref) => !ref.name.endsWith('/HEAD'))
    .map((ref) => {
      const kind: RefSummary['kind'] = ref.name.startsWith('refs/heads/')
        ? 'branch'
        : ref.name.startsWith('refs/remotes/')
          ? 'remote'
          : ref.name.startsWith('refs/tags/')
            ? 'tag'
            : 'other';
      const summary: RefSummary = {
        name: ref.name,
        shortName: ref.shortName,
        kind,
        commit: ref.objectId,
      };
      if (ref.upstream) summary.upstream = ref.upstream;
      if (kind === 'remote') summary.remote = ref.shortName.split('/')[0];
      if (kind === 'branch' && ref.shortName === current) {
        if (typeof status.branch.ahead === 'number') summary.ahead = status.branch.ahead;
        if (typeof status.branch.behind === 'number') summary.behind = status.branch.behind;
      }
      return summary;
    });
}
