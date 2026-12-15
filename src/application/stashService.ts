import * as vscode from 'vscode';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import { stashIndex } from '../git/parsers/stashList';
import { pickRepository } from './repositoryPicker';
import { summarizeConflictPaths } from '../domain/operation/conflictNavigation';

export interface StashEntry {
  repoId: RepositoryId;
  selector: string;
  index: number;
  message: string;
  date?: string;
}

export interface StashTarget {
  repoId: RepositoryId;
  selector: string;
}

/**
 * Stash workflow on Git's native stash objects. Apply keeps the stash, Pop
 * removes it only when Git succeeds, Drop always asks first. A conflicting
 * apply/pop leaves the stash in place and reports the unmerged entries.
 */
export class StashService {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly logger: Logger,
  ) {}

  async list(repoId: RepositoryId): Promise<StashEntry[]> {
    const entry = this.registry.get(repoId);
    if (!entry) return [];
    const parsed = await entry.git.stashList();
    return parsed.map((stash) => {
      const item: StashEntry = {
        repoId,
        selector: stash.selector,
        index: stashIndex(stash.selector),
        message: stash.message,
      };
      if (stash.date) item.date = stash.date;
      return item;
    });
  }

  async create(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const status = await entry.git.status();
    if (status.changes.length === 0) {
      void vscode.window.showInformationMessage('Nothing to stash.');
      return;
    }

    const candidates = status.changes.filter((change) => !change.ignored);
    const picked = await vscode.window.showQuickPick(
      candidates.map((change) => ({
        label: change.path,
        description: change.untracked
          ? 'untracked'
          : change.originalPath
            ? `renamed from ${change.originalPath}`
            : undefined,
        path: change.path,
        untracked: change.untracked,
      })),
      { canPickMany: true, placeHolder: 'Files to stash (leave empty to stash everything)' },
    );
    if (!picked) return;
    const paths = picked.map((item) => item.path);

    const message = await vscode.window.showInputBox({
      title: 'Stash changes',
      prompt: 'Stash message (optional)',
      placeHolder: 'WIP',
      ignoreFocusOut: true,
    });
    if (message === undefined) return;

    const scope = await vscode.window.showQuickPick(
      [
        { label: 'Tracked changes', value: false },
        { label: 'Include untracked files', value: true },
      ],
      { placeHolder: 'What should the stash include?' },
    );
    if (!scope) return;
    // Untracked selections require -u, otherwise Git cannot match the pathspec.
    const includeUntracked = scope.value || picked.some((item) => item.untracked);

    try {
      await entry.git.stashCreate(message.trim(), includeUntracked, paths.length > 0 ? paths : undefined);
    } catch (error) {
      this.fail('Stash failed', error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage('Changes stashed', 3000);
  }

  async apply(target?: StashTarget): Promise<void> {
    await this.applyOrPop(target, 'apply');
  }

  async pop(target?: StashTarget): Promise<void> {
    await this.applyOrPop(target, 'pop');
  }

  async drop(target?: StashTarget): Promise<void> {
    const resolved = await this.resolveTarget(target);
    if (!resolved) return;
    const { entry, stash } = resolved;

    const confirmation = await vscode.window.showWarningMessage(
      `Drop ${stash.selector}: ${stash.message}? This cannot be undone.`,
      { modal: true },
      'Drop',
    );
    if (confirmation !== 'Drop') return;

    try {
      await entry.git.stashDrop(stash.selector);
    } catch (error) {
      this.fail('Drop stash failed', error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage('Stash dropped', 3000);
  }

  private async applyOrPop(target: StashTarget | undefined, mode: 'apply' | 'pop'): Promise<void> {
    const resolved = await this.resolveTarget(target);
    if (!resolved) return;
    const { entry, stash } = resolved;

    try {
      if (mode === 'apply') await entry.git.stashApply(stash.selector);
      else await entry.git.stashPop(stash.selector);
    } catch (error) {
      // A conflicting stash application leaves the stash entries in place.
      const status = await entry.git.status().catch(() => undefined);
      const conflicts = status ? status.changes.filter((change) => change.conflicted).map((change) => change.path) : [];
      if (conflicts.length > 0) {
        const choice = await vscode.window.showWarningMessage(
          `Stash ${mode} produced ${conflicts.length} conflict(s) (the stash was kept): ${summarizeConflictPaths(conflicts)}`,
          'Open Merge Editor',
        );
        if (choice === 'Open Merge Editor' && conflicts[0]) {
          await vscode.commands.executeCommand(
            'ideagit.openConflictMerge',
            entry.identity.repoId,
            conflicts[0],
          );
        }
      } else {
        this.fail(`Stash ${mode} failed`, error);
      }
      await this.refresh.refresh(entry.identity.repoId);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(mode === 'apply' ? 'Stash applied' : 'Stash popped', 3000);
  }

  private async resolveTarget(
    target?: StashTarget,
  ): Promise<{ entry: import('./repositoryRegistry').RegisteredRepository; stash: StashEntry } | undefined> {
    if (target) {
      const entry = this.registry.get(target.repoId);
      if (!entry) return undefined;
      const stash = (await this.list(target.repoId)).find((item) => item.selector === target.selector);
      if (!stash) {
        void vscode.window.showErrorMessage('This stash no longer exists. Refresh and try again.');
        return undefined;
      }
      return { entry, stash };
    }

    const all: StashEntry[] = [];
    for (const repository of this.registry.all()) {
      all.push(...(await this.list(repository.identity.repoId)));
    }
    if (all.length === 0) {
      void vscode.window.showInformationMessage('No stashes found.');
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      all.map((stash) => ({
        label: stash.selector,
        description: stash.message,
        detail: stash.date,
        stash,
      })),
      { placeHolder: 'Select stash' },
    );
    if (!picked) return undefined;
    const entry = this.registry.get(picked.stash.repoId);
    return entry ? { entry, stash: picked.stash } : undefined;
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`${title}: ${message}`);
  }
}
