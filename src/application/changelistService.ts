import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import type { RepositoryId } from '../domain/repository/repositoryId';
import {
  assignPath,
  assignPaths,
  createChangelist,
  deleteChangelist,
  ensureChangelists,
  findList,
  migrateRenamedPaths,
  renameChangelist,
  setActiveChangelist,
  type ChangelistRecord,
  type RepositoryChangelists,
} from '../domain/changelist/changelistState';
import type { FileChange } from '../domain/status/fileChange';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { Logger } from '../common/logger';
import { pickRepository } from './repositoryPicker';
import { t } from '../common/i18n';
import type { VersionedJsonStore } from '../persistence/versionedJsonStore';

export interface ChangelistTarget {
  repoId: RepositoryId;
  listId: string;
}

/**
 * Changelist metadata in a versioned, locked JSON document shared by all
 * windows of the workspace. Mutations are applied under the lock to the
 * freshest state, so two windows cannot overwrite each other.
 * Every operation is pure metadata: no Git command is executed here.
 */
export class ChangelistService implements vscode.Disposable {
  private store: Record<string, RepositoryChangelists>;
  private version: number;
  private readonly watcher: vscode.FileSystemWatcher;
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;

  constructor(
    private readonly versioned: VersionedJsonStore<Record<string, RepositoryChangelists>>,
    private readonly registry: RepositoryRegistry,
    private readonly logger: Logger,
  ) {
    const initial = versioned.readSync();
    this.store = initial.data;
    this.version = initial.version;

    // Another window may write the shared document; reload it when it changes.
    const directory = path.dirname(versioned.filePath);
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(directory), path.basename(versioned.filePath)),
    );
    const reload = (): void => {
      const document = this.versioned.readSync();
      if (document.version <= this.version) return;
      this.version = document.version;
      this.store = document.data;
      this._onDidChange.fire();
    };
    this.watcher.onDidChange(reload);
    this.watcher.onDidCreate(reload);
    this.watcher.onDidDelete(reload);
  }

  get(repoId: RepositoryId, now = Date.now()): RepositoryChangelists {
    const normalized = ensureChangelists(this.store[repoId], now);
    if (normalized !== this.store[repoId]) this.store[repoId] = normalized;
    return normalized;
  }

  async create(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;
    const name = await vscode.window.showInputBox({
      title: t('New Changelist'),
      prompt: t('Changelist name'),
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : t('Name is required')),
    });
    if (!name) return;
    const repoId = entry.identity.repoId;
    try {
      await this.mutate(repoId, (state) => createChangelist(state, name, `cl-${randomUUID()}`, Date.now()));
    } catch (error) {
      this.fail(t('Create changelist failed'), error);
    }
  }

  async rename(target?: ChangelistTarget): Promise<void> {
    const picked = await this.pickList(target);
    if (!picked) return;
    const name = await vscode.window.showInputBox({
      title: t('Rename Changelist'),
      value: picked.list.name,
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : t('Name is required')),
    });
    if (!name) return;
    try {
      await this.mutate(picked.repoId, (state) => renameChangelist(state, picked.list.id, name, Date.now()));
    } catch (error) {
      this.fail(t('Rename changelist failed'), error);
    }
  }

  async remove(target?: ChangelistTarget): Promise<void> {
    const picked = await this.pickList(target);
    if (!picked) return;
    if (picked.list.isDefault) {
      void vscode.window.showInformationMessage(t('The default changelist cannot be deleted.'));
      return;
    }
    const confirmation = await vscode.window.showWarningMessage(
      t("Delete changelist '{0}'? Its files move to the default changelist.", picked.list.name),
      { modal: true },
      t('Delete'),
    );
    if (confirmation !== t('Delete')) return;
    try {
      await this.mutate(picked.repoId, (state) => deleteChangelist(state, picked.list.id, Date.now()));
    } catch (error) {
      this.fail(t('Delete changelist failed'), error);
    }
  }

  async setActive(target?: ChangelistTarget): Promise<void> {
    const picked = await this.pickList(target);
    if (!picked) return;
    try {
      await this.mutate(picked.repoId, (state) => setActiveChangelist(state, picked.list.id));
    } catch (error) {
      this.fail(t('Set active changelist failed'), error);
    }
  }

  async moveFile(target?: { repoId: RepositoryId; path: string }): Promise<void> {
    let repoId = target?.repoId;
    let filePath = target?.path;
    if (!repoId || !filePath) {
      const entry = await pickRepository(this.registry);
      if (!entry) return;
      repoId = entry.identity.repoId;
      const status = await entry.git.status();
      const picked = await vscode.window.showQuickPick(
        status.changes.map((change) => ({
          label: change.path,
          description: change.originalPath ? `renamed from ${change.originalPath}` : undefined,
          path: change.path,
        })),
        { placeHolder: t('File to move') },
      );
      if (!picked) return;
      filePath = picked.path;
    }

    const state = this.get(repoId);
    const targetList = await vscode.window.showQuickPick(
      state.lists.map((list) => ({
        label: list.name,
        description: list.isDefault ? t('default') : list.id === state.activeId ? t('active') : undefined,
        list,
      })),
      { placeHolder: t('Move {0} to changelist', filePath) },
    );
    if (!targetList) return;
    try {
      await this.mutate(repoId, (current) => assignPath(current, filePath, targetList.list.id));
    } catch (error) {
      this.fail(t('Move file failed'), error);
    }
  }

  /** Assigns several paths to one changelist in a single persisted update. */
  async assignFiles(repoId: RepositoryId, paths: readonly string[], listId: string): Promise<void> {
    await this.mutate(repoId, (state) => assignPaths(state, paths, listId));
  }

  /** Migrates assignments when Git reports renames. Called by the tree on refresh. */
  async syncAssignments(repoId: RepositoryId, changes: readonly FileChange[]): Promise<void> {
    const renames = changes
      .filter((change) => change.originalPath)
      .map((change) => ({ from: change.originalPath as string, to: change.path }));
    if (renames.length === 0) return;
    await this.mutate(repoId, (state) => migrateRenamedPaths(state, renames));
  }

  private async pickList(
    target?: ChangelistTarget,
  ): Promise<{ repoId: RepositoryId; list: ChangelistRecord } | undefined> {
    if (target) {
      const list = findList(this.get(target.repoId), target.listId);
      return list ? { repoId: target.repoId, list } : undefined;
    }
    const entry = await pickRepository(this.registry);
    if (!entry) return undefined;
    const state = this.get(entry.identity.repoId);
    const picked = await vscode.window.showQuickPick(
      state.lists.map((list) => ({
        label: list.name,
        description: list.isDefault ? t('default') : list.id === state.activeId ? t('active') : undefined,
        list,
      })),
      { placeHolder: t('Select changelist') },
    );
    return picked ? { repoId: entry.identity.repoId, list: picked.list } : undefined;
  }

  private async mutate(
    repoId: RepositoryId,
    mutator: (state: RepositoryChangelists) => RepositoryChangelists,
  ): Promise<void> {
    let changed = false;
    const result = await this.versioned.mutate((data) => {
      const current = ensureChangelists(data[repoId], Date.now());
      const next = mutator(current);
      if (next === current) return data;
      changed = true;
      return { ...data, [repoId]: next };
    });
    if (!changed) return;
    this.version = result.version;
    this.store = result.data;
    this._onDidChange.fire();
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    void vscode.window.showErrorMessage(t('{0}: {1}', title, error instanceof Error ? error.message : String(error)));
  }

  dispose(): void {
    this.watcher.dispose();
    this._onDidChange.dispose();
  }
}
