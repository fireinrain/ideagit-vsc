import * as vscode from 'vscode';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry, RegisteredRepository } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import { pickRepository } from './repositoryPicker';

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
      title: 'New Branch',
      prompt: 'Branch name (branches from the current HEAD)',
      ignoreFocusOut: true,
      validateInput: async (value) =>
        (await entry.git.isValidBranchName(value.trim())) ? undefined : 'Invalid branch name',
    });
    if (!name) return;

    const mode = await vscode.window.showQuickPick(
      [
        { label: 'Create', value: false },
        { label: 'Create and Checkout', value: true },
      ],
      { placeHolder: `Create '${name.trim()}'` },
    );
    if (!mode) return;

    if (mode.value) {
      await this.checkoutWithPreflight(entry, name.trim(), true);
      return;
    }
    try {
      await entry.git.createBranch(name.trim(), 'HEAD');
    } catch (error) {
      this.fail('Create branch failed', error);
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
      title: `Rename '${resolved.branchName}'`,
      value: resolved.branchName,
      ignoreFocusOut: true,
      validateInput: async (value) =>
        (await resolved.entry.git.isValidBranchName(value.trim())) ? undefined : 'Invalid branch name',
    });
    if (!name || name.trim() === resolved.branchName) return;
    try {
      await resolved.entry.git.renameBranch(resolved.branchName, name.trim());
    } catch (error) {
      this.fail('Rename branch failed', error);
      return;
    }
    await this.refresh.refresh(resolved.entry.identity.repoId);
  }

  async merge(target?: BranchTarget): Promise<void> {
    const resolved = await this.resolveAnyBranch(target, 'Branch to merge into the current branch');
    if (!resolved) return;
    const { entry, branchName } = resolved;

    const status = await entry.git.status();
    const current = status.branch.head;
    if (!current || current === '(detached)') {
      void vscode.window.showErrorMessage('Cannot merge into a detached HEAD.');
      return;
    }
    if (branchName === current) {
      void vscode.window.showInformationMessage('Cannot merge a branch into itself.');
      return;
    }
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        `Cannot merge while a ${operation.kind} operation is in progress. Finish or abort it first.`,
      );
      return;
    }
    if (status.changes.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        `Merging with ${status.changes.length} uncommitted change(s) may fail or mix them into the merge. No stash will be created.`,
        { modal: true },
        'Merge Anyway',
      );
      if (answer !== 'Merge Anyway') return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      `Merge '${branchName}' into '${current}'?`,
      { modal: true },
      'Merge',
    );
    if (confirmation !== 'Merge') return;

    await this.runWithConflictReporting(entry, 'Merge', () => entry.git.merge(branchName));
  }

  async rebase(target?: BranchTarget): Promise<void> {
    const resolved = await this.resolveAnyBranch(target, 'Branch to rebase onto');
    if (!resolved) return;
    const { entry, branchName } = resolved;

    const status = await entry.git.status();
    const current = status.branch.head;
    if (!current || current === '(detached)') {
      void vscode.window.showErrorMessage('Cannot rebase a detached HEAD.');
      return;
    }
    if (branchName === current) {
      void vscode.window.showInformationMessage('Cannot rebase a branch onto itself.');
      return;
    }
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        `Cannot rebase while a ${operation.kind} operation is in progress. Finish or abort it first.`,
      );
      return;
    }
    if (status.changes.length > 0) {
      void vscode.window.showErrorMessage('Rebase requires a clean working tree. Commit or stash your changes first.');
      return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      `Rebase '${current}' onto '${branchName}'? This rewrites the local history of the current branch.`,
      { modal: true },
      'Rebase',
    );
    if (confirmation !== 'Rebase') return;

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
          `${label} stopped with ${after.kind} conflicts${after.conflicts > 0 ? ` (${after.conflicts} file(s))` : ''}. Resolve them, then continue or abort.`,
          'Open Git Log',
        );
        if (choice === 'Open Git Log') await vscode.commands.executeCommand('ideagit.openLog', entry.identity.repoId);
        return;
      }
      this.fail(`${label} failed`, error);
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
            ? 'remote'
            : ref.name.startsWith('refs/tags/')
              ? 'tag'
              : 'local',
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
      void vscode.window.showErrorMessage('No remote branches found. Fetch a remote first.');
      return;
    }
    const current = refs.find((ref) => ref.name === `refs/heads/${branchName}`)?.upstream;
    const picked = await vscode.window.showQuickPick(
      remotes.map((ref) => ({
        label: ref.shortName,
        description: ref.shortName === current ? 'current upstream' : undefined,
      })),
      { placeHolder: `Upstream for '${branchName}'` },
    );
    if (!picked) return;
    if (picked.label === current) {
      void vscode.window.showInformationMessage(`'${branchName}' already tracks '${picked.label}'.`);
      return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      `Set upstream of '${branchName}' to '${picked.label}'?`,
      { modal: true },
      'Set Upstream',
    );
    if (confirmation !== 'Set Upstream') return;

    try {
      await entry.git.setBranchUpstream(branchName, picked.label);
    } catch (error) {
      this.fail('Set upstream failed', error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(`'${branchName}' now tracks '${picked.label}'`, 3000);
  }

  async unsetUpstream(target?: BranchTarget): Promise<void> {
    const resolved = await this.resolveLocalBranch(target);
    if (!resolved) return;
    const { entry, branchName } = resolved;

    const refs = await entry.git.refs();
    const upstream = refs.find((ref) => ref.name === `refs/heads/${branchName}`)?.upstream;
    if (!upstream) {
      void vscode.window.showInformationMessage(`'${branchName}' has no upstream.`);
      return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      `Unset upstream '${upstream}' from '${branchName}'?`,
      { modal: true },
      'Unset Upstream',
    );
    if (confirmation !== 'Unset Upstream') return;

    try {
      await entry.git.unsetBranchUpstream(branchName);
    } catch (error) {
      this.fail('Unset upstream failed', error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(`Upstream removed from '${branchName}'`, 3000);
  }

  async remove(target?: BranchTarget): Promise<void> {    const resolved = await this.resolveLocalBranch(target);
    if (!resolved) return;
    const { entry, branchName } = resolved;

    const status = await entry.git.status();
    if (status.branch.head === branchName) {
      void vscode.window.showErrorMessage('Cannot delete the current branch.');
      return;
    }
    const worktrees = await entry.git.worktrees();
    if (worktrees.some((worktree) => worktree.branch === `refs/heads/${branchName}`)) {
      void vscode.window.showErrorMessage(`Branch '${branchName}' is checked out in another worktree.`);
      return;
    }

    const merged = await entry.git.isBranchMerged(branchName, 'HEAD').catch(() => false);
    let force = false;
    if (!merged) {
      const answer = await vscode.window.showWarningMessage(
        `Branch '${branchName}' has commits not merged into the current HEAD. Deleting it can lose them.`,
        { modal: true },
        'Force Delete',
      );
      if (answer !== 'Force Delete') return;
      force = true;
    } else {
      const answer = await vscode.window.showWarningMessage(
        `Delete branch '${branchName}'?`,
        { modal: true },
        'Delete',
      );
      if (answer !== 'Delete') return;
    }

    try {
      await entry.git.deleteBranch(branchName, force);
    } catch (error) {
      this.fail('Delete branch failed', error);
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
      this.fail('Checkout failed', error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(`Checked out '${branchName}'`, 3000);
  }

  /** Shared preflight for any branch switch: idle operation + dirty warning. */
  private async confirmCheckout(entry: RegisteredRepository, description: string): Promise<boolean> {
    const status = await entry.git.status();
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        `Cannot switch branches while a ${operation.kind} operation is in progress. Finish or abort it first.`,
      );
      return false;
    }
    if (status.changes.length > 0) {
      const answer = await vscode.window.showWarningMessage(
        `Switching to ${description} with ${status.changes.length} uncommitted change(s) may fail or carry them along. No stash will be created.`,
        { modal: true },
        'Checkout Anyway',
      );
      if (answer !== 'Checkout Anyway') return false;
    }
    return true;
  }

  private async checkoutRemote(entry: RegisteredRepository, shortName: string): Promise<void> {
    const slash = shortName.indexOf('/');
    if (slash <= 0 || slash === shortName.length - 1) {
      void vscode.window.showErrorMessage(`Unexpected remote branch name: ${shortName}`);
      return;
    }
    const branchName = shortName.slice(slash + 1);

    if (await entry.git.localBranchExists(branchName)) {
      const answer = await vscode.window.showWarningMessage(
        `Local branch '${branchName}' already exists. Check it out instead?`,
        { modal: true },
        'Checkout Local',
      );
      if (answer !== 'Checkout Local') return;
      await this.checkoutWithPreflight(entry, branchName, false);
      return;
    }

    if (!(await this.confirmCheckout(entry, `a new local branch '${branchName}' tracking '${shortName}'`))) {
      return;
    }
    try {
      await entry.git.checkoutTrackingBranch(branchName, shortName);
    } catch (error) {
      this.fail('Checkout failed', error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(`Checked out '${branchName}' tracking '${shortName}'`, 3000);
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
        description: ref.isHead ? 'current' : ref.upstream,
      })),
      { placeHolder: 'Select local branch' },
    );
    return picked ? { entry, branchName: picked.label } : undefined;
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    void vscode.window.showErrorMessage(`${title}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
