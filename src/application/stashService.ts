import * as vscode from 'vscode';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import { stashIndex } from '../git/parsers/stashList';
import { pickRepository } from './repositoryPicker';
import { summarizeConflictPaths } from '../domain/operation/conflictNavigation';
import type { FileChangeEntry } from '../domain/commit/commit';
import { t } from '../common/i18n';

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
      void vscode.window.showInformationMessage(t('Nothing to stash.'));
      return;
    }

    const candidates = status.changes.filter((change) => !change.ignored);
    const picked = await vscode.window.showQuickPick(
      candidates.map((change) => ({
        label: change.path,
        description: change.untracked
          ? t('untracked')
          : change.originalPath
            ? t('renamed from {0}', change.originalPath)
            : undefined,
        path: change.path,
        untracked: change.untracked,
      })),
      { canPickMany: true, placeHolder: t('Files to stash (leave empty to stash everything)') },
    );
    if (!picked) return;
    const paths = picked.map((item) => item.path);

    const message = await vscode.window.showInputBox({
      title: t('Stash changes'),
      prompt: t('Stash message (optional)'),
      placeHolder: t('WIP'),
      ignoreFocusOut: true,
    });
    if (message === undefined) return;

    const scope = await vscode.window.showQuickPick(
      [
        { label: t('Tracked changes'), value: false },
        { label: t('Include untracked files'), value: true },
      ],
      { placeHolder: t('What should the stash include?') },
    );
    if (!scope) return;
    // Untracked selections require -u, otherwise Git cannot match the pathspec.
    const includeUntracked = scope.value || picked.some((item) => item.untracked);

    try {
      await entry.git.stashCreate(message.trim(), includeUntracked, paths.length > 0 ? paths : undefined);
    } catch (error) {
      this.fail(t('Stash failed'), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(t('Changes stashed'), 3000);
  }

  async apply(target?: StashTarget): Promise<void> {
    await this.applyOrPop(target, 'apply');
  }

  /** Files contained in a stash entry (for the tree children). */
  async files(repoId: RepositoryId, selector: string): Promise<FileChangeEntry[]> {
    const entry = this.registry.get(repoId);
    if (!entry) return [];
    return entry.git.stashFiles(selector);
  }

  /** Opens a stash patch in a read-only diff document. */
  async preview(target?: StashTarget): Promise<void> {
    const resolved = await this.resolveTarget(target);
    if (!resolved) return;
    const patch = await resolved.entry.git.stashPatch(resolved.stash.selector);
    if (!patch.trim()) {
      void vscode.window.showInformationMessage(t('This stash contains no textual changes.'));
      return;
    }
    const document = await vscode.workspace.openTextDocument({ language: 'diff', content: patch });
    await vscode.window.showTextDocument(document, { preview: true });
  }

  /** Applies one file from a stash to the working tree; the stash is kept. */
  async applyFile(target?: StashTarget & { path?: string }): Promise<void> {
    const resolved = await this.resolveTarget(
      target ? { repoId: target.repoId, selector: target.selector } : undefined,
    );
    if (!resolved) return;
    const { entry, stash } = resolved;

    let filePath = target?.path;
    if (!filePath) {
      const files = await entry.git.stashFiles(stash.selector);
      if (files.length === 0) {
        void vscode.window.showInformationMessage(t('This stash contains no changed files.'));
        return;
      }
      const picked = await vscode.window.showQuickPick(
        files.map((file) => ({ label: file.path, description: file.status, path: file.path })),
        { placeHolder: t('Select file to apply from {0}', stash.selector) },
      );
      if (!picked) return;
      filePath = picked.path;
    }

    const patch = await entry.git.stashFilePatch(stash.selector, filePath);
    if (!patch.trim()) {
      void vscode.window.showInformationMessage(t('No changes for this file in the stash.'));
      return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      t('Apply changes of {0} from {1}? The stash is kept.', filePath, stash.selector),
      { modal: true },
      t('Apply'),
    );
    if (confirmation !== t('Apply')) return;

    try {
      await entry.git.applyPatch(patch);
    } catch (error) {
      this.fail(t('Apply stash file failed (the stash was kept)'), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(t('Stash file applied'), 3000);
  }

  async pop(target?: StashTarget): Promise<void> {
    await this.applyOrPop(target, 'pop');
  }

  async drop(target?: StashTarget): Promise<void> {
    const resolved = await this.resolveTarget(target);
    if (!resolved) return;
    const { entry, stash } = resolved;

    const confirmation = await vscode.window.showWarningMessage(
      t('Drop {0}: {1}? This cannot be undone.', stash.selector, stash.message),
      { modal: true },
      t('Drop'),
    );
    if (confirmation !== t('Drop')) return;

    try {
      await entry.git.stashDrop(stash.selector);
    } catch (error) {
      this.fail(t('Drop stash failed'), error);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(t('Stash dropped'), 3000);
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
          t('Stash {0} produced {1} conflict(s) (the stash was kept): {2}', mode, conflicts.length, summarizeConflictPaths(conflicts)),
          t('Open Merge Editor'),
        );
        if (choice === t('Open Merge Editor') && conflicts[0]) {
          await vscode.commands.executeCommand(
            'ideagit.openConflictMerge',
            entry.identity.repoId,
            conflicts[0],
          );
        }
      } else {
        this.fail(t('Stash {0} failed', mode), error);
      }
      await this.refresh.refresh(entry.identity.repoId);
      return;
    }
    await this.refresh.refresh(entry.identity.repoId);
    vscode.window.setStatusBarMessage(t(mode === 'apply' ? 'Stash applied' : 'Stash popped'), 3000);
  }

  private async resolveTarget(
    target?: StashTarget,
  ): Promise<{ entry: import('./repositoryRegistry').RegisteredRepository; stash: StashEntry } | undefined> {
    if (target) {
      const entry = this.registry.get(target.repoId);
      if (!entry) return undefined;
      const stash = (await this.list(target.repoId)).find((item) => item.selector === target.selector);
      if (!stash) {
        void vscode.window.showErrorMessage(t('This stash no longer exists. Refresh and try again.'));
        return undefined;
      }
      return { entry, stash };
    }

    const all: StashEntry[] = [];
    for (const repository of this.registry.all()) {
      all.push(...(await this.list(repository.identity.repoId)));
    }
    if (all.length === 0) {
      void vscode.window.showInformationMessage(t('No stashes found.'));
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      all.map((stash) => ({
        label: stash.selector,
        description: stash.message,
        detail: stash.date,
        stash,
      })),
      { placeHolder: t('Select stash') },
    );
    if (!picked) return undefined;
    const entry = this.registry.get(picked.stash.repoId);
    return entry ? { entry, stash: picked.stash } : undefined;
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(t('{0}: {1}', title, message));
  }
}
