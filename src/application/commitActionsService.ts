import * as vscode from 'vscode';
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
        vscode.window.setStatusBarMessage('Commit hash copied', 2000);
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
      void vscode.window.showInformationMessage('Already at this commit.');
      return false;
    }

    const status = await entry.git.status();
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        `Cannot checkout while a ${operation.kind} operation is in progress. Finish or abort it first.`,
      );
      return false;
    }
    if (status.changes.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        `Checking out ${hash.slice(0, 8)} with ${status.changes.length} uncommitted change(s) may fail or carry them to the new HEAD. No stash will be created.`,
        { modal: true },
        'Checkout Anyway',
      );
      if (answer !== 'Checkout Anyway') return false;
    }

    try {
      await entry.git.checkoutCommit(hash);
      vscode.window.setStatusBarMessage(`Checked out ${hash.slice(0, 8)}`, 3000);
      return true;
    } catch (error) {
      this.fail('Checkout failed', error);
      return false;
    }
  }

  private async createBranch(repoId: RepositoryId, hash: string): Promise<boolean> {    const entry = this.registry.get(repoId);
    if (!entry) return false;

    const name = await vscode.window.showInputBox({
      title: `New branch from ${hash.slice(0, 8)}`,
      prompt: 'Branch name',
      ignoreFocusOut: true,
      validateInput: async (value) => {
        const trimmed = value.trim();
        if (!trimmed) return 'Branch name is required';
        return (await entry.git.isValidBranchName(trimmed)) ? undefined : 'Invalid branch name';
      },
    });
    if (!name) return false;

    try {
      await entry.git.createBranch(name.trim(), hash);
      void vscode.window.showInformationMessage(`Branch '${name.trim()}' created at ${hash.slice(0, 8)}.`);
      return true;
    } catch (error) {
      this.fail('Create branch failed', error);
      return false;
    }
  }

  private async createTag(repoId: RepositoryId, hash: string): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    const name = await vscode.window.showInputBox({
      title: `New tag at ${hash.slice(0, 8)}`,
      prompt: 'Tag name',
      ignoreFocusOut: true,
      validateInput: async (value) =>
        (await entry.git.isValidTagName(value.trim())) ? undefined : 'Invalid tag name',
    });
    if (!name) return false;
    const message = await vscode.window.showInputBox({
      title: 'Tag message (optional)',
      prompt: 'Leave empty for a lightweight tag',
      ignoreFocusOut: true,
    });
    if (message === undefined) return false;
    try {
      await entry.git.createTag(name.trim(), hash, message.trim() || undefined);
    } catch (error) {
      this.fail('Create tag failed', error);
      return false;
    }
    return true;
  }

  private async resetHere(repoId: RepositoryId, hash: string): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    const mode = await vscode.window.showQuickPick(
      [
        { label: 'Soft', value: 'soft' as const, description: 'Move HEAD only; keep index and working tree' },
        { label: 'Mixed', value: 'mixed' as const, description: 'Move HEAD and reset index; keep working tree' },
        { label: 'Hard', value: 'hard' as const, description: 'Reset HEAD, index and working tree (can lose changes)' },
      ],
      { placeHolder: `Reset current branch to ${hash.slice(0, 8)}` },
    );
    if (!mode) return false;

    const confirmation = await vscode.window.showWarningMessage(
      `Reset current branch to ${hash.slice(0, 8)} with --${mode.value}? ${mode.description}`,
      { modal: true },
      `Reset --${mode.value}`,
    );
    if (confirmation !== `Reset --${mode.value}`) return false;

    if (mode.value === 'hard') {
      const typed = await vscode.window.showInputBox({
        title: 'Confirm hard reset',
        prompt: 'Type RESET to discard uncommitted changes',
        ignoreFocusOut: true,
        validateInput: (value) => (value === 'RESET' ? undefined : 'Type RESET exactly'),
      });
      if (typed !== 'RESET') return false;
    }

    try {
      await entry.git.reset(mode.value, hash);
    } catch (error) {
      this.fail('Reset failed', error);
      return false;
    }
    return true;
  }

  private fail(title: string, error: unknown): void {    this.logger.error(title, error);
    const message =
      error instanceof GitCommandError
        ? error.failure.summary
        : error instanceof Error
          ? error.message
          : String(error);
    void vscode.window.showErrorMessage(`${title}: ${message}`);
  }
}
