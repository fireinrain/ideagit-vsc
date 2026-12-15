import * as vscode from 'vscode';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry, RegisteredRepository } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import { pickRepository } from './repositoryPicker';
import { t } from '../common/i18n';

export interface BranchTarget {
  repoId: RepositoryId;
  branchName: string;
  /** 'remote' means a remote-tracking branch that needs a local tracking branch. */
  kind?: 'branch' | 'remote' | 'tag';
}

/**
 * Branch lifecycle with safety preflights: no checkout during an in-progress
 * operation, no automatic stash, no deletion of the current branch or a branch
 * used by another worktree, and a forced delete only after an explicit prompt.
 */
export class BranchService {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly logger: Logger,
  ) {}

  async create(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const name = await vscode.window.showInputBox({
      title: t('New Branch'),
      prompt: t('Branch name (branches from the current HEAD)'),
      ignoreFocusOut: true,
      validateInput: async (value) =>
        (await entry.git.isValidBranchName(value.trim())) ? undefined : t('Invalid branch name'),
    });
    if (!name) return;

    const mode = await vscode.window.showQuickPick(
      [
        { label: t('Create'), value: false },
        { label: t('Create and Checkout'), value: true },
      ],
      { placeHolder: t("Create '{0}'", name.trim()) },
    );
    if (!mode) return;

    if (mode.value) {
      await this.checkoutWithPreflight(entry, name.trim(), true);
      return;
    }
    try {
      await entry.git.createBranch(name.trim(), 'HEAD');
    } catch (error) {
      this.fail(t('Create branch failed'), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
  }

  async checkout(target?: BranchTarget): Promise<void> {
    if (target?.kind === 'remote') {
      const entry = this.registry.get(target.repoId);
      if (entry) await this.checkoutRemote(entry, target.branchName);
      return;
    }
    const resolved = await this.resolveLocalBranch(target);
    if (!resolved) return;
    await this.checkoutWithPreflight(resolved.entry, resolved.branchName, false);
  }

  async rename(target?: BranchTarget): Promise<void> {
    const resolved = await this.resolveLocalBranch(target);
    if (!resolved) return;
    const name = await vscode.window.showInputBox({
      title: t("Rename '{0}'", resolved.branchName),
      value: resolved.branchName,
      ignoreFocusOut: true,
      validateInput: async (value) =>
        (await resolved.entry.git.isValidBranchName(value.trim())) ? undefined : t('Invalid branch name'),
    });
    if (!name || name.trim() === resolved.branchName) return;
    try {
      await resolved.entry.git.renameBranch(resolved.branchName, name.trim());
    } catch (error) {
      this.fail(t('Rename branch failed'), error);
      return;
    }
    await this.refresh.refresh(resolved.entry.identity.repoId);
  }

  async merge(target?: BranchTarget): Promise<void> {
    const resolved = await this.resolveAnyBranch(target, t('Branch to merge into the current branch'));
    if (!resolved) return;
    const { entry, branchName } = resolved;

    const status = await entry.git.status();
    const current = status.branch.head;
    if (!current || current === '(detached)') {
      void vscode.window.showErrorMessage(t('Cannot merge into a detached HEAD.'));
      return;
    }
    if (branchName === current) {
      void vscode.window.showInformationMessage(t('Cannot merge a branch into itself.'));
      return;
    }
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        t('Cannot merge while a {0} operation is in progress. Finish or abort it first.', operation.kind),
      );
      return;
    }
    if (status.changes.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        t('Merging with {0} uncommitted change(s) may fail or mix them into the merge. No stash will be created.', status.changes.length),
        { modal: true },
        t('Merge Anyway'),
      );
      if (answer !== t('Merge Anyway')) return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      t("Merge '{0}' into '{1}'?", branchName, current),
      { modal: true },
      t('Merge'),
    );
    if (confirmation !== t('Merge')) return;

    await this.runWithConflictReporting(entry, 'Merge', () => entry.git.merge(branchName));
  }

  async rebase(target?: BranchTarget): Promise<void> {
    const resolved = await this.resolveAnyBranch(target, t('Branch to rebase onto'));
    if (!resolved) return;
    const { entry, branchName } = resolved;

    const status = await entry.git.status();
    const current = status.branch.head;
    if (!current || current === '(detached)') {
      void vscode.window.showErrorMessage(t('Cannot rebase a detached HEAD.'));
      return;
    }
    if (branchName === current) {
      void vscode.window.showInformationMessage(t('Cannot rebase a branch onto itself.'));
      return;
    }
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        t('Cannot rebase while a {0} operation is in progress. Finish or abort it first.', operation.kind),
      );
      return;
    }
    if (status.changes.length > 0) {
      void vscode.window.showErrorMessage(t('Rebase requires a clean working tree. Commit or stash your changes first.'));
      return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      t("Rebase '{0}' onto '{1}'? This rewrites the local history of the current branch.", current, branchName),
      { modal: true },
      t('Rebase'),
    );
    if (confirmation !== t('Rebase')) return;

    await this.runWithConflictReporting(entry, 'Rebase', () => entry.git.rebase(branchName));
  }

  private async runWithConflictReporting(
    entry: RegisteredRepository,
    label: 'Merge' | 'Rebase',
    action: () => Promise<void>,
  ): Promise<void> {
    try {
      await action();
    } catch (error) {
      // A stopped operation is not a plain failure: Git keeps its state.
      const after = await entry.git.operationState();
      if (after.kind !== 'idle') {
        await this.refresh.refresh(entry.identity.repoId);
        const choice = await vscode.window.showWarningMessage(
          after.conflicts > 0
            ? t('{0} stopped with {1} conflicts ({2} file(s)). Resolve them, then continue or abort.', label, after.kind, after.conflicts)
            : t('{0} stopped with {1} conflicts. Resolve them, then continue or abort.', label, after.kind),
          t('Open Git Log'),
        );
        if (choice === t('Open Git Log')) await vscode.commands.executeCommand('ideagit.openLog', entry.identity.repoId);
        return;
      }
      this.fail(t('{0} failed', label), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
  }

  private async resolveAnyBranch(
    target: BranchTarget | undefined,
    placeHolder: string,
  ): Promise<{ entry: RegisteredRepository; branchName: string } | undefined> {
    if (target) {
      const entry = this.registry.get(target.repoId);
      return entry ? { entry, branchName: target.branchName } : undefined;
    }
    const entry = await pickRepository(this.registry);
    if (!entry) return undefined;
    const refs = await entry.git.refs();
    const picked = await vscode.window.showQuickPick(
      refs
        .filter(
          (ref) =>
            ref.name.startsWith('refs/heads/') ||
            ref.name.startsWith('refs/remotes/') ||
            ref.name.startsWith('refs/tags/'),
        )
        .map((ref) => ({
          label: ref.shortName,
          description: ref.name.startsWith('refs/remotes/')
            ? t('remote')
            : ref.name.startsWith('refs/tags/')
              ? t('tag')
              : t('local'),
        })),
      { placeHolder },
    );
    return picked ? { entry, branchName: picked.label } : undefined;
  }

  async setUpstream(target?: BranchTarget): Promise<void> {
    const resolved = await this.resolveLocalBranch(target);
    if (!resolved) return;
    const { entry, branchName } = resolved;

    const refs = await entry.git.refs();
    const remotes = refs.filter(
      (ref) => ref.name.startsWith('refs/remotes/') && !ref.name.endsWith('/HEAD'),
    );
    if (remotes.length === 0) {
      void vscode.window.showErrorMessage(t('No remote branches found. Fetch a remote first.'));
      return;
    }
    const current = refs.find((ref) => ref.name === `refs/heads/${branchName}`)?.upstream;
    const picked = await vscode.window.showQuickPick(
      remotes.map((ref) => ({
        label: ref.shortName,
        description: ref.shortName === current ? t('current upstream') : undefined,
      })),
      { placeHolder: t("Upstream for '{0}'", branchName) },
    );
    if (!picked) return;
    if (picked.label === current) {
      void vscode.window.showInformationMessage(t("'{0}' already tracks '{1}'.", branchName, picked.label));
      return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      t("Set upstream of '{0}' to '{1}'?", branchName, picked.label),
      { modal: true },
      t('Set Upstream'),
    );
    if (confirmation !== t('Set Upstream')) return;

    try {
      await entry.git.setBranchUpstream(branchName, picked.label);
    } catch (error) {
      this.fail(t('Set upstream failed'), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(t("'{0}' now tracks '{1}'", branchName, picked.label), 3000);
  }

  async unsetUpstream(target?: BranchTarget): Promise<void> {
    const resolved = await this.resolveLocalBranch(target);
    if (!resolved) return;
    const { entry, branchName } = resolved;

    const refs = await entry.git.refs();
    const upstream = refs.find((ref) => ref.name === `refs/heads/${branchName}`)?.upstream;
    if (!upstream) {
      void vscode.window.showInformationMessage(t("'{0}' has no upstream.", branchName));
      return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      t("Unset upstream '{0}' from '{1}'?", upstream, branchName),
      { modal: true },
      t('Unset Upstream'),
    );
    if (confirmation !== t('Unset Upstream')) return;

    try {
      await entry.git.unsetBranchUpstream(branchName);
    } catch (error) {
      this.fail(t('Unset upstream failed'), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(t("Upstream removed from '{0}'", branchName), 3000);
  }

  async remove(target?: BranchTarget): Promise<void> {
    const resolved = await this.resolveLocalBranch(target);
    if (!resolved) return;
    const { entry, branchName } = resolved;

    const status = await entry.git.status();
    if (status.branch.head === branchName) {
      void vscode.window.showErrorMessage(t('Cannot delete the current branch.'));
      return;
    }
    const worktrees = await entry.git.worktrees();
    if (worktrees.some((worktree) => worktree.branch === `refs/heads/${branchName}`)) {
      void vscode.window.showErrorMessage(t("Branch '{0}' is checked out in another worktree.", branchName));
      return;
    }

    const merged = await entry.git.isBranchMerged(branchName, 'HEAD').catch(() => false);
    let force = false;
    if (!merged) {
      const answer = await vscode.window.showWarningMessage(
        t("Branch '{0}' has commits not merged into the current HEAD. Deleting it can lose them.", branchName),
        { modal: true },
        t('Force Delete'),
      );
      if (answer !== t('Force Delete')) return;
      force = true;
    } else {
      const answer = await vscode.window.showWarningMessage(
        t("Delete branch '{0}'?", branchName),
        { modal: true },
        t('Delete'),
      );
      if (answer !== t('Delete')) return;
    }

    try {
      await entry.git.deleteBranch(branchName, force);
    } catch (error) {
      this.fail(t('Delete branch failed'), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
  }

  private async checkoutWithPreflight(
    entry: RegisteredRepository,
    branchName: string,
    create: boolean,
  ): Promise<void> {
    if (!(await this.confirmCheckout(entry, `'${branchName}'`))) return;
    try {
      await entry.git.checkoutBranch(branchName, create);
    } catch (error) {
      this.fail(t('Checkout failed'), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(t("Checked out '{0}'", branchName), 3000);
  }

  /** Shared preflight for any branch switch: idle operation + dirty warning. */
  private async confirmCheckout(entry: RegisteredRepository, description: string): Promise<boolean> {
    const status = await entry.git.status();
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        t('Cannot switch branches while a {0} operation is in progress. Finish or abort it first.', operation.kind),
      );
      return false;
    }
    if (status.changes.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        t('Switching to {0} with {1} uncommitted change(s) may fail or carry them along. No stash will be created.', description, status.changes.length),
        { modal: true },
        t('Checkout Anyway'),
      );
      if (answer !== t('Checkout Anyway')) return false;
    }
    return true;
  }

  private async checkoutRemote(entry: RegisteredRepository, shortName: string): Promise<void> {
    const slash = shortName.indexOf('/');
    if (slash <= 0 || slash === shortName.length - 1) {
      void vscode.window.showErrorMessage(t('Unexpected remote branch name: {0}', shortName));
      return;
    }
    const branchName = shortName.slice(slash + 1);

    if (await entry.git.localBranchExists(branchName)) {
      const answer = await vscode.window.showWarningMessage(
        t("Local branch '{0}' already exists. Check it out instead?", branchName),
        { modal: true },
        t('Checkout Local'),
      );
      if (answer !== t('Checkout Local')) return;
      await this.checkoutWithPreflight(entry, branchName, false);
      return;
    }

    if (!(await this.confirmCheckout(entry, t("a new local branch '{0}' tracking '{1}'", branchName, shortName)))) {
      return;
    }
    try {
      await entry.git.checkoutTrackingBranch(branchName, shortName);
    } catch (error) {
      this.fail(t('Checkout failed'), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(t("Checked out '{0}' tracking '{1}'", branchName, shortName), 3000);
  }

  private async resolveLocalBranch(
    target?: BranchTarget,
  ): Promise<{ entry: RegisteredRepository; branchName: string } | undefined> {
    if (target) {
      const entry = this.registry.get(target.repoId);
      return entry ? { entry, branchName: target.branchName } : undefined;
    }
    const entry = await pickRepository(this.registry);
    if (!entry) return undefined;
    const refs = await entry.git.refs();
    const local = refs.filter((ref) => ref.name.startsWith('refs/heads/'));
    const picked = await vscode.window.showQuickPick(
      local.map((ref) => ({
        label: ref.shortName,
        description: ref.isHead ? t('current') : ref.upstream,
      })),
      { placeHolder: t('Select local branch') },
    );
    return picked ? { entry, branchName: picked.label } : undefined;
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    void vscode.window.showErrorMessage(`${title}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
