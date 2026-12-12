import * as vscode from 'vscode';
import * as path from 'node:path';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import { isPathInside } from '../common/pathSafety';
import { pickRepository } from './repositoryPicker';

export interface WorktreeItem {
  repoId: RepositoryId;
  path: string;
  ref: string;
  branch?: string;
  main: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

export interface WorktreeTarget {
  repoId: RepositoryId;
  path: string;
}

/**
 * Worktree lifecycle. Each worktree is a real directory with its own HEAD and
 * index, so removal checks the worktree's own status and refuses when it has
 * changes. Force removal is intentionally not exposed.
 */
export class WorktreeService {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly logger: Logger,
  ) {}

  async list(repoId: RepositoryId): Promise<WorktreeItem[]> {
    const entry = this.registry.get(repoId);
    if (!entry) return [];
    const worktrees = await entry.git.worktrees();
    return worktrees.map((worktree, index) => {
      const item: WorktreeItem = {
        repoId,
        path: worktree.path,
        ref: worktree.branch ?? worktree.head ?? '',
        main: index === 0,
        detached: worktree.detached,
        locked: worktree.locked,
        prunable: worktree.prunable,
      };
      if (worktree.branch) item.branch = worktree.branch.replace(/^refs\/heads\//, '');
      return item;
    });
  }

  async create(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const suggested = path.join(
      path.dirname(entry.identity.rootPath),
      `${path.basename(entry.identity.rootPath)}-worktree`,
    );
    const targetPath = await vscode.window.showInputBox({
      title: 'New Worktree',
      prompt: 'Target directory (absolute path). It must not exist or must be empty.',
      value: suggested,
      ignoreFocusOut: true,
      validateInput: (value) => {
        const trimmed = value.trim();
        if (!trimmed) return 'Path is required';
        if (!path.isAbsolute(trimmed)) return 'Use an absolute path';
        if (path.resolve(trimmed) === entry.identity.rootPath) return 'The worktree cannot be the repository itself';
        return undefined;
      },
    });
    if (!targetPath) return;
    const resolvedPath = path.resolve(targetPath.trim());

    const worktrees = await entry.git.worktrees();
    const checkedOut = new Set(worktrees.map((worktree) => worktree.branch).filter((branch): branch is string => Boolean(branch)));
    const refs = await entry.git.refs();
    const localBranches = refs
      .filter((ref) => ref.name.startsWith('refs/heads/'))
      .map((ref) => ref.name)
      .filter((name) => !checkedOut.has(name));

    const options: { label: string; description?: string; value: { kind: 'existing'; branch: string } | { kind: 'new' } | { kind: 'detach' } }[] = [
      { label: 'Create new branch…', value: { kind: 'new' } },
      ...localBranches.map((name) => ({
        label: name.replace(/^refs\/heads\//, ''),
        description: 'Check out existing branch',
        value: { kind: 'existing' as const, branch: name.replace(/^refs\/heads\//, '') },
      })),
      { label: 'Detached HEAD at current HEAD', value: { kind: 'detach' } },
    ];
    const picked = await vscode.window.showQuickPick(options, { placeHolder: 'Branch for the new worktree' });
    if (!picked) return;

    let addOptions: { branch?: string; startPoint?: string; createBranch?: boolean };
    if (picked.value.kind === 'new') {
      const branchName = await vscode.window.showInputBox({
        title: 'New branch name',
        ignoreFocusOut: true,
        validateInput: async (value) =>
          (await entry.git.isValidBranchName(value.trim())) ? undefined : 'Invalid branch name',
      });
      if (!branchName) return;
      addOptions = { branch: branchName.trim(), createBranch: true, startPoint: 'HEAD' };
    } else if (picked.value.kind === 'existing') {
      addOptions = { branch: picked.value.branch };
    } else {
      addOptions = { startPoint: 'HEAD' };
    }

    const summary = addOptions.createBranch
      ? `Create worktree at ${resolvedPath} with new branch '${addOptions.branch}'?`
      : addOptions.branch
        ? `Create worktree at ${resolvedPath} checking out '${addOptions.branch}'?`
        : `Create worktree at ${resolvedPath} at detached HEAD?`;
    const confirmation = await vscode.window.showWarningMessage(summary, { modal: true }, 'Create');
    if (confirmation !== 'Create') return;

    try {
      await entry.git.worktreeAdd(resolvedPath, addOptions);
    } catch (error) {
      this.fail('Create worktree failed', error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    const action = await vscode.window.showInformationMessage(
      `Worktree created at ${resolvedPath}.`,
      'Open in New Window',
    );
    if (action === 'Open in New Window') {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(resolvedPath), {
        forceNewWindow: true,
      });
    }
  }

  async prune(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;
    const worktrees = await entry.git.worktrees();
    const prunable = worktrees.filter((worktree) => worktree.prunable).length;
    const confirmation = await vscode.window.showWarningMessage(
      prunable > 0
        ? `Prune ${prunable} stale worktree record(s)? Missing directories are not restored.`
        : 'No prunable worktrees were reported. Run `git worktree prune` anyway? It only removes stale metadata.',
      { modal: true },
      'Prune',
    );
    if (confirmation !== 'Prune') return;
    try {
      await entry.git.worktreePrune();
    } catch (error) {
      this.fail('Prune worktrees failed', error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage('Worktree metadata pruned', 3000);
  }

  async lock(target?: WorktreeTarget): Promise<void> {
    const resolved = await this.resolveTarget(target);
    if (!resolved) return;
    const { repoId, worktree } = resolved;
    const entry = this.registry.get(repoId);
    if (!entry) return;
    if (worktree.locked) {
      void vscode.window.showInformationMessage('This worktree is already locked.');
      return;
    }
    const reason = await vscode.window.showInputBox({
      title: `Lock worktree ${worktree.path}`,
      prompt: 'Optional lock reason',
      ignoreFocusOut: true,
    });
    if (reason === undefined) return;
    try {
      await entry.git.worktreeLock(worktree.path, reason.trim() || undefined);
    } catch (error) {
      this.fail('Lock worktree failed', error);
      return;
    }
    await this.refresh.refresh(repoId);
    vscode.window.setStatusBarMessage('Worktree locked', 3000);
  }

  async unlock(target?: WorktreeTarget): Promise<void> {
    const resolved = await this.resolveTarget(target);
    if (!resolved) return;
    const { repoId, worktree } = resolved;
    const entry = this.registry.get(repoId);
    if (!entry) return;
    if (!worktree.locked) {
      void vscode.window.showInformationMessage('This worktree is not locked.');
      return;
    }
    try {
      await entry.git.worktreeUnlock(worktree.path);
    } catch (error) {
      this.fail('Unlock worktree failed', error);
      return;
    }
    await this.refresh.refresh(repoId);
    vscode.window.setStatusBarMessage('Worktree unlocked', 3000);
  }

  async open(target?: WorktreeTarget): Promise<void> {    const resolved = await this.resolveTarget(target);
    if (!resolved) return;
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(resolved.worktree.path), {
      forceNewWindow: true,
    });
  }

  async remove(target?: WorktreeTarget): Promise<void> {
    const resolved = await this.resolveTarget(target);
    if (!resolved) return;
    const { repoId, worktree } = resolved;
    if (worktree.main) {
      void vscode.window.showErrorMessage('The main worktree cannot be removed.');
      return;
    }
    if (worktree.locked) {
      void vscode.window.showErrorMessage('This worktree is locked. Unlock it with Git before removing it.');
      return;
    }
    if (this.isOpenInWorkspace(worktree.path)) {
      void vscode.window.showErrorMessage('This worktree is open in the current VS Code window. Close it first.');
      return;
    }

    const entry = this.registry.get(repoId);
    if (!entry) return;
    try {
      const status = await entry.git.worktreeStatus(worktree.path);
      const changes = status.changes.length;
      if (changes > 0) {
        void vscode.window.showErrorMessage(
          `Worktree at ${worktree.path} has ${changes} uncommitted or untracked change(s). Clean it before removing.`,
        );
        return;
      }
    } catch (error) {
      this.fail('Cannot inspect worktree', error);
      return;
    }

    const confirmation = await vscode.window.showWarningMessage(
      `Remove worktree at ${worktree.path}? Its directory will be deleted.`,
      { modal: true },
      'Remove',
    );
    if (confirmation !== 'Remove') return;

    try {
      await entry.git.worktreeRemove(worktree.path, false);
    } catch (error) {
      this.fail('Remove worktree failed', error);
      return;
    }
    await this.refresh.refresh(repoId);
    vscode.window.setStatusBarMessage('Worktree removed', 3000);
  }

  private isOpenInWorkspace(worktreePath: string): boolean {
    return (vscode.workspace.workspaceFolders ?? []).some(
      (folder) => folder.uri.scheme === 'file' && isPathInside(worktreePath, folder.uri.fsPath),
    );
  }

  private async resolveTarget(
    target?: WorktreeTarget,
  ): Promise<{ repoId: RepositoryId; worktree: WorktreeItem } | undefined> {
    if (target) {
      const worktree = (await this.list(target.repoId)).find((item) => item.path === target.path);
      if (!worktree) {
        void vscode.window.showErrorMessage('This worktree no longer exists. Refresh and try again.');
        return undefined;
      }
      return { repoId: target.repoId, worktree };
    }
    const all: WorktreeItem[] = [];
    for (const entry of this.registry.all()) all.push(...(await this.list(entry.identity.repoId)));
    if (all.length === 0) {
      void vscode.window.showInformationMessage('No worktrees found.');
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      all.map((worktree) => ({
        label: worktree.branch ?? worktree.path,
        description: worktree.path,
        detail: worktree.main ? 'main worktree' : worktree.detached ? 'detached HEAD' : 'linked worktree',
        worktree,
      })),
      { placeHolder: 'Select worktree' },
    );
    return picked ? { repoId: picked.worktree.repoId, worktree: picked.worktree } : undefined;
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`${title}: ${message}`);
  }
}
