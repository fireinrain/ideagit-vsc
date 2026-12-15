import * as vscode from 'vscode';
import * as path from 'node:path';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry, RegisteredRepository } from './repositoryRegistry';
import { pickRepository } from './repositoryPicker';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import { GitCommandError, type PullStrategy } from '../git/gitRepository';
import { summarizeBatch, type BatchResult, type BatchStatus } from './batchSummary';
import { parseUpstream } from '../domain/repository/upstreamTarget';

/** fetch --prune is opt-in: it deletes remote-tracking refs. */
function fetchPrune(): boolean {
  return vscode.workspace.getConfiguration('ideagit').get<boolean>('fetch.prune', false);
}

/**
 * Fetch/Push workflow. Never forces, never stashes, and never changes the
 * working tree. Credentials are handled by Git's credential helper / SSH agent;
 * this extension never stores or logs them.
 */
export class RemoteService {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly logger: Logger,
  ) {}

  /** Fetches every registered repository sequentially; failures do not stop the batch. */
  async fetchAll(): Promise<void> {
    await this.runBatch('Fetch', async (entry, signal) => {
      const remotes = await entry.git.remotes();
      if (remotes.length === 0) return { status: 'skipped' };
      await entry.git.fetch(undefined, signal, fetchPrune());
      return { status: 'ok' };
    });
  }

  /** Pulls every repository that has an upstream, using the merge strategy. */
  async pullAll(): Promise<void> {
    await this.runBatch('Pull', async (entry, signal) => {
      const status = await entry.git.status();
      const target = parseUpstream(status.branch.upstream);
      if (!status.branch.head || status.branch.head === '(detached)' || !target) {
        return { status: 'skipped' };
      }
      await entry.git.pull(target.remote, target.branch, 'merge', signal);
      return { status: 'ok' };
    });
  }

  /** Pushes every repository that has an upstream. Never forces. */
  async pushAll(): Promise<void> {
    await this.runBatch('Push', async (entry, signal) => {
      const status = await entry.git.status();
      const target = parseUpstream(status.branch.upstream);
      if (!status.branch.head || status.branch.head === '(detached)' || !target) {
        return { status: 'skipped' };
      }
      await entry.git.push(target.remote, target.branch, {}, signal);
      return { status: 'ok' };
    });
  }

  /**
   * Runs one action per repository sequentially with a single cancellable
   * progress notification, then reports an aggregated result.
   */
  private async runBatch(
    kind: 'Fetch' | 'Pull' | 'Push',
    action: (entry: RegisteredRepository, signal: AbortSignal) => Promise<{ status: BatchStatus }>,
  ): Promise<void> {
    const repos = this.registry.all();
    if (repos.length === 0) {
      void vscode.window.showErrorMessage('No Git repository found.');
      return;
    }
    const controller = new AbortController();
    const results: BatchResult[] = [];
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `${kind} all repositories…`,
        cancellable: true,
      },
      async (progress, token) => {
        token.onCancellationRequested(() => controller.abort());
        for (const entry of repos) {
          if (controller.signal.aborted) break;
          const label = path.basename(entry.identity.rootPath) || entry.identity.rootPath;
          progress.report({ message: label });
          const result: BatchResult = { repoId: entry.identity.repoId, label, status: 'skipped' };
          try {
            const outcome = await action(entry, controller.signal);
            result.status = outcome.status;
            if (outcome.status === 'ok') await this.refresh.refresh(entry.identity.repoId);
          } catch (error) {
            if (controller.signal.aborted) break;
            result.status = 'failed';
            result.error = error instanceof Error ? error.message : String(error);
          }
          results.push(result);
        }
      },
    );

    const summary = summarizeBatch(results);
    if (controller.signal.aborted) {
      vscode.window.setStatusBarMessage(`${kind} cancelled: ${summary.message}`, 4000);
      return;
    }
    if (summary.failed > 0) {
      void vscode.window.showWarningMessage(`${kind} finished with failures. ${summary.failures.join(' | ')}`);
    } else {
      vscode.window.setStatusBarMessage(`${kind} completed: ${summary.message}`, 4000);
    }
  }

  async fetch(candidate?: RepositoryId): Promise<void> {    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;
    const remotes = await entry.git.remotes();
    if (remotes.length === 0) {
      void vscode.window.showErrorMessage('No remote configured for this repository.');
      return;
    }

    let remote: string | undefined;
    if (remotes.length === 1) {
      remote = remotes[0];
    } else {
      const picked = await vscode.window.showQuickPick(
        [{ label: 'All remotes', value: undefined }, ...remotes.map((name) => ({ label: name, value: name }))],
        { placeHolder: 'Fetch from…' },
      );
      if (!picked) return;
      remote = picked.value;
    }

    const controller = new AbortController();
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Fetching ${remote ?? 'all remotes'}…`,
        cancellable: true,
      },
      async (_progress, token) => {
        token.onCancellationRequested(() => controller.abort());
        try {
          await entry.git.fetch(remote, controller.signal, fetchPrune());
        } catch (error) {
          if (!controller.signal.aborted) this.fail('Fetch failed', error);
          return;
        }
      },
    );
    await this.refresh.refresh(entry.identity.repoId);
    if (!controller.signal.aborted) vscode.window.setStatusBarMessage('Fetch completed', 3000);
  }

  async push(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const status = await entry.git.status();
    const branch = status.branch.head;
    if (!branch || branch === '(detached)') {
      void vscode.window.showErrorMessage('Cannot push from a detached HEAD. Check out a branch first.');
      return;
    }

    let remote: string;
    let remoteBranch: string;
    let setUpstream = false;
    const upstream = status.branch.upstream;
    const target = parseUpstream(upstream);
    if (target) {
      remote = target.remote;
      remoteBranch = target.branch;
    } else {
      const remotes = await entry.git.remotes();
      if (remotes.length === 0) {
        void vscode.window.showErrorMessage('No remote configured for this repository.');
        return;
      }
      const picked =
        remotes.length === 1
          ? remotes[0]
          : await vscode.window.showQuickPick(remotes, {
              placeHolder: `Remote for '${branch}' (no upstream configured)`,
            });
      if (!picked) return;
      remote = picked;
      remoteBranch = branch;
      setUpstream = true;
    }

    const confirmation = await vscode.window.showWarningMessage(
      `Push '${branch}' to ${remote}/${remoteBranch}?`,
      { modal: true },
      'Push',
    );
    if (confirmation !== 'Push') return;

    const controller = new AbortController();
    let pushed = false;
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Pushing ${branch} to ${remote}/${remoteBranch}…`,
        cancellable: true,
      },
      async (_progress, token) => {
        token.onCancellationRequested(() => controller.abort());
        try {
          await entry.git.push(remote, remoteBranch, { setUpstream }, controller.signal);
          pushed = true;
        } catch (error) {
          if (!controller.signal.aborted) this.failPush(error);
          return;
        }
      },
    );
    await this.refresh.refresh(entry.identity.repoId);
    if (pushed) vscode.window.showInformationMessage(`Pushed '${branch}' to ${remote}/${remoteBranch}.`);
  }

  async pull(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const status = await entry.git.status();
    const branch = status.branch.head;
    if (!branch || branch === '(detached)') {
      void vscode.window.showErrorMessage('Cannot pull into a detached HEAD. Check out a branch first.');
      return;
    }
    const upstream = status.branch.upstream;
    const target = parseUpstream(upstream);
    if (!target) {
      void vscode.window.showErrorMessage(
        'No upstream configured for this branch. Set an upstream (for example by pushing once) before pulling.',
      );
      return;
    }
    const remote = target.remote;
    const remoteBranch = target.branch;

    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        `Cannot pull while a ${operation.kind} operation is in progress. Finish or abort it first.`,
      );
      return;
    }

    const picked = await vscode.window.showQuickPick(
      [
        { label: 'Merge', value: 'merge' as const, description: 'git pull --no-rebase (may create a merge commit)' },
        { label: 'Rebase', value: 'rebase' as const, description: 'git pull --rebase (replays local commits on top)' },
        { label: 'Fast-forward only', value: 'ff-only' as const, description: 'Fail when the branch has diverged' },
      ],
      { placeHolder: `Pull strategy for ${remote}/${remoteBranch} into ${branch}` },
    );
    if (!picked) return;
    const strategy: PullStrategy = picked.value;

    if (status.changes.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        `Pulling with ${status.changes.length} uncommitted change(s) may fail or modify them (${strategy}). No stash will be created.`,
        { modal: true },
        'Pull Anyway',
      );
      if (answer !== 'Pull Anyway') return;
    }

    const controller = new AbortController();
    let pulled = false;
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Pulling ${remote}/${remoteBranch} (${strategy})…`,
        cancellable: true,
      },
      async (_progress, token) => {
        token.onCancellationRequested(() => controller.abort());
        try {
          await entry.git.pull(remote, remoteBranch, strategy, controller.signal);
          pulled = true;
        } catch (error) {
          if (controller.signal.aborted) return;
          // A pull that stops on conflicts is not a plain failure: Git keeps
          // the merge/rebase state. Report it and keep everything in place.
          const after = await entry.git.operationState();
          if (after.kind !== 'idle') {
            void vscode.window
              .showWarningMessage(
                `Pull stopped with ${after.kind} conflicts${after.conflicts > 0 ? ` (${after.conflicts} file(s))` : ''}. Resolve them, then continue or abort the operation.`,
                'Open Git Log',
              )
              .then((action) => {
                if (action === 'Open Git Log') void vscode.commands.executeCommand('ideagit.openLog', entry.identity.repoId);
              });
            return;
          }
          this.fail('Pull failed', error);
          return;
        }
      },
    );
    await this.refresh.refresh(entry.identity.repoId);
    if (pulled) vscode.window.showInformationMessage(`Pulled ${remote}/${remoteBranch} (${strategy}).`);
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    const message =
      error instanceof GitCommandError
        ? error.failure.summary
        : error instanceof Error
          ? error.message
          : String(error);
    void vscode.window.showErrorMessage(`${title}: ${message}`);
  }

  private failPush(error: unknown): void {
    if (error instanceof GitCommandError && /non-fast-forward|\[rejected\]/i.test(error.failure.stderr)) {
      this.logger.warn('Push rejected: non-fast-forward');
      void vscode.window.showErrorMessage(
        'Push rejected: the remote has commits you do not have. Pull or rebase first, then push again.',
      );
      return;
    }
    this.fail('Push failed', error);
  }
}
