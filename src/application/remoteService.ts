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
import { t } from '../common/i18n';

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
      void vscode.window.showErrorMessage(t('No Git repository found.'));
      return;
    }
    const controller = new AbortController();
    const results: BatchResult[] = [];
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: t('{0} all repositories…', kind),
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
      vscode.window.setStatusBarMessage(t('{0} cancelled: {1}', kind, summary.message), 4000);
      return;
    }
    if (summary.failed > 0) {
      void vscode.window.showWarningMessage(t('{0} finished with failures. {1}', kind, summary.failures.join(' | ')));
    } else {
      vscode.window.setStatusBarMessage(t('{0} completed: {1}', kind, summary.message), 4000);
    }
  }

  async fetch(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;
    const remotes = await entry.git.remotes();
    if (remotes.length === 0) {
      void vscode.window.showErrorMessage(t('No remote configured for this repository.'));
      return;
    }

    let remote: string | undefined;
    if (remotes.length === 1) {
      remote = remotes[0];
    } else {
      const picked = await vscode.window.showQuickPick(
        [{ label: t('All remotes'), value: undefined }, ...remotes.map((name) => ({ label: name, value: name }))],
        { placeHolder: t('Fetch from…') },
      );
      if (!picked) return;
      remote = picked.value;
    }

    const controller = new AbortController();
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: t('Fetching {0}…', remote ?? t('all remotes')),
        cancellable: true,
      },
      async (_progress, token) => {
        token.onCancellationRequested(() => controller.abort());
        try {
          await entry.git.fetch(remote, controller.signal, fetchPrune());
        } catch (error) {
          if (!controller.signal.aborted) this.fail(t('Fetch failed'), error);
          return;
        }
      },
    );
    await this.refresh.refresh(entry.identity.repoId);
    if (!controller.signal.aborted) vscode.window.setStatusBarMessage(t('Fetch completed'), 3000);
  }

  async push(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const status = await entry.git.status();
    const branch = status.branch.head;
    if (!branch || branch === '(detached)') {
      void vscode.window.showErrorMessage(t('Cannot push from a detached HEAD. Check out a branch first.'));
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
        void vscode.window.showErrorMessage(t('No remote configured for this repository.'));
        return;
      }
      const picked =
        remotes.length === 1
          ? remotes[0]
          : await vscode.window.showQuickPick(remotes, {
              placeHolder: t("Remote for '{0}' (no upstream configured)", branch),
            });
      if (!picked) return;
      remote = picked;
      remoteBranch = branch;
      setUpstream = true;
    }

    const confirmation = await vscode.window.showWarningMessage(
      t("Push '{0}' to {1}/{2}?", branch, remote, remoteBranch),
      { modal: true },
      t('Push'),
    );
    if (confirmation !== t('Push')) return;

    const controller = new AbortController();
    let pushed = false;
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: t('Pushing {0} to {1}/{2}…', branch, remote, remoteBranch),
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
    if (pushed) vscode.window.showInformationMessage(t("Pushed '{0}' to {1}/{2}.", branch, remote, remoteBranch));
  }

  async pull(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const status = await entry.git.status();
    const branch = status.branch.head;
    if (!branch || branch === '(detached)') {
      void vscode.window.showErrorMessage(t('Cannot pull into a detached HEAD. Check out a branch first.'));
      return;
    }
    const upstream = status.branch.upstream;
    const target = parseUpstream(upstream);
    if (!target) {
      void vscode.window.showErrorMessage(
        t('No upstream configured for this branch. Set an upstream (for example by pushing once) before pulling.'),
      );
      return;
    }
    const remote = target.remote;
    const remoteBranch = target.branch;

    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        t('Cannot pull while a {0} operation is in progress. Finish or abort it first.', operation.kind),
      );
      return;
    }

    const picked = await vscode.window.showQuickPick(
      [
        { label: t('Merge'), value: 'merge' as const, description: t('git pull --no-rebase (may create a merge commit)') },
        { label: t('Rebase'), value: 'rebase' as const, description: t('git pull --rebase (replays local commits on top)') },
        { label: t('Fast-forward only'), value: 'ff-only' as const, description: t('Fail when the branch has diverged') },
      ],
      { placeHolder: t('Pull strategy for {0}/{1} into {2}', remote, remoteBranch, branch) },
    );
    if (!picked) return;
    const strategy: PullStrategy = picked.value;

    if (status.changes.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        t('Pulling with {0} uncommitted change(s) may fail or modify them ({1}). No stash will be created.', status.changes.length, strategy),
        { modal: true },
        t('Pull Anyway'),
      );
      if (answer !== t('Pull Anyway')) return;
    }

    const controller = new AbortController();
    let pulled = false;
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: t('Pulling {0}/{1} ({2})…', remote, remoteBranch, strategy),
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
                after.conflicts > 0
                  ? t('Pull stopped with {0} conflicts ({1} file(s)). Resolve them, then continue or abort the operation.', after.kind, after.conflicts)
                  : t('Pull stopped with {0} conflicts. Resolve them, then continue or abort the operation.', after.kind),
                t('Open Git Log'),
              )
              .then((action) => {
                if (action === t('Open Git Log')) void vscode.commands.executeCommand('ideagit.openLog', entry.identity.repoId);
              });
            return;
          }
          this.fail(t('Pull failed'), error);
          return;
        }
      },
    );
    await this.refresh.refresh(entry.identity.repoId);
    if (pulled) vscode.window.showInformationMessage(t('Pulled {0}/{1} ({2}).', remote, remoteBranch, strategy));
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    const message =
      error instanceof GitCommandError
        ? error.failure.summary
        : error instanceof Error
          ? error.message
          : String(error);
    void vscode.window.showErrorMessage(t('{0}: {1}', title, message));
  }

  private failPush(error: unknown): void {
    if (error instanceof GitCommandError && /non-fast-forward|\[rejected\]/i.test(error.failure.stderr)) {
      this.logger.warn('Push rejected: non-fast-forward');
      void vscode.window.showErrorMessage(
        t('Push rejected: the remote has commits you do not have. Pull or rebase first, then push again.'),
      );
      return;
    }
    this.fail(t('Push failed'), error);
  }
}
