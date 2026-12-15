import * as vscode from 'vscode';
import { t } from '../common/i18n';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import { GitCommandError } from '../git/gitRepository';
import type { CommitAction } from '../protocol/messages';

/**
 * Commit-level actions triggered from the Log context menu.
 *
 * Write actions always run a preflight first: an in-progress merge/rebase
 * blocks checkout, and a dirty working tree requires an explicit modal
 * confirmation. Nothing is ever stashed automatically.
 */
export class CommitActionsService {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly logger: Logger,
  ) {}

  /** Returns true when repository state may have changed and views should refresh. */
  async run(repoId: RepositoryId, hash: string, action: CommitAction): Promise<boolean> {
    switch (action) {
      case 'copyHash':
        await vscode.env.clipboard.writeText(hash);
        vscode.window.setStatusBarMessage(t('Commit hash copied'), 2000);
        return false;
      case 'checkout':
        return this.checkout(repoId, hash);
      case 'createBranch':
        return this.createBranch(repoId, hash);
      case 'createTag':
        return this.createTag(repoId, hash);
      case 'resetHere':
        return this.resetHere(repoId, hash);
      case 'interactiveRebase':
      case 'compareWithLocal':
      case 'openRemoteCommit':
        // Handled by the Log view (command delegation / native diff).
        return false;
    }
  }

  private async checkout(repoId: RepositoryId, hash: string): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;

    const snapshot = this.refresh.getSnapshot(repoId);
    const headCommit =
      snapshot && (snapshot.head.kind === 'attached' || snapshot.head.kind === 'detached')
        ? snapshot.head.commit
        : undefined;
    if (headCommit === hash) {
      void vscode.window.showInformationMessage(t('Already at this commit.'));
      return false;
    }

    const status = await entry.git.status();
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        t('Cannot checkout while a {0} operation is in progress. Finish or abort it first.', operation.kind),
      );
      return false;
    }
    if (status.changes.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        t('Checking out {0} with {1} uncommitted change(s) may fail or carry them to the new HEAD. No stash will be created.', hash.slice(0, 8), status.changes.length),
        { modal: true },
        t('Checkout Anyway'),
      );
      if (answer !== t('Checkout Anyway')) return false;
    }

    try {
      await entry.git.checkoutCommit(hash);
      vscode.window.setStatusBarMessage(t('Checked out {0}', hash.slice(0, 8)), 3000);
      return true;
    } catch (error) {
      this.fail(t('Checkout failed'), error);
      return false;
    }
  }

  private async createBranch(repoId: RepositoryId, hash: string): Promise<boolean> {    const entry = this.registry.get(repoId);
    if (!entry) return false;

    const name = await vscode.window.showInputBox({
      title: t('New branch from {0}', hash.slice(0, 8)),
      prompt: t('Branch name'),
      ignoreFocusOut: true,
      validateInput: async (value) => {
        const trimmed = value.trim();
        if (!trimmed) return t('Branch name is required');
        return (await entry.git.isValidBranchName(trimmed)) ? undefined : t('Invalid branch name');
      },
    });
    if (!name) return false;

    try {
      await entry.git.createBranch(name.trim(), hash);
      void vscode.window.showInformationMessage(t("Branch '{0}' created at {1}.", name.trim(), hash.slice(0, 8)));
      return true;
    } catch (error) {
      this.fail(t('Create branch failed'), error);
      return false;
    }
  }

  private async createTag(repoId: RepositoryId, hash: string): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    const name = await vscode.window.showInputBox({
      title: t('New tag at {0}', hash.slice(0, 8)),
      prompt: t('Tag name'),
      ignoreFocusOut: true,
      validateInput: async (value) =>
        (await entry.git.isValidTagName(value.trim())) ? undefined : t('Invalid tag name'),
    });
    if (!name) return false;
    const message = await vscode.window.showInputBox({
      title: t('Tag message (optional)'),
      prompt: t('Leave empty for a lightweight tag'),
      ignoreFocusOut: true,
    });
    if (message === undefined) return false;
    try {
      await entry.git.createTag(name.trim(), hash, message.trim() || undefined);
    } catch (error) {
      this.fail(t('Create tag failed'), error);
      return false;
    }
    return true;
  }

  private async resetHere(repoId: RepositoryId, hash: string): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    const mode = await vscode.window.showQuickPick(
      [
        { label: t('Soft'), value: 'soft' as const, description: t('Move HEAD only; keep index and working tree') },
        { label: t('Mixed'), value: 'mixed' as const, description: t('Move HEAD and reset index; keep working tree') },
        { label: t('Hard'), value: 'hard' as const, description: t('Reset HEAD, index and working tree (can lose changes)') },
      ],
      { placeHolder: t('Reset current branch to {0}', hash.slice(0, 8)) },
    );
    if (!mode) return false;

    const confirmation = await vscode.window.showWarningMessage(
      t('Reset current branch to {0} with --{1}? {2}', hash.slice(0, 8), mode.value, mode.description),
      { modal: true },
      t('Reset --{0}', mode.value),
    );
    if (confirmation !== t('Reset --{0}', mode.value)) return false;

    if (mode.value === 'hard') {
      const typed = await vscode.window.showInputBox({
        title: t('Confirm hard reset'),
        prompt: t('Type RESET to discard uncommitted changes'),
        ignoreFocusOut: true,
        validateInput: (value) => (value === 'RESET' ? undefined : t('Type RESET exactly')),
      });
      if (typed !== 'RESET') return false;
    }

    try {
      await entry.git.reset(mode.value, hash);
    } catch (error) {
      this.fail(t('Reset failed'), error);
      return false;
    }
    return true;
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
}
