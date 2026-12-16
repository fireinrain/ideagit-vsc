import * as vscode from 'vscode';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import { ShelfStore, shelfPatchFileName, shelfTitleFromFileName, type ShelfEntry } from '../persistence/shelfStore';
import { pickRepository } from './repositoryPicker';
import type { RegisteredRepository } from './repositoryRegistry';
import { t } from '../common/i18n';
import type { ChangelistService } from './changelistService';
import type { ChangelistRecord } from '../domain/changelist/changelistState';
import { splitPatchByFile, type NamedFilePatch } from '../git/parsers/unifiedDiff';

/**
 * Shelf workflow: a plugin-managed patch snapshot, deliberately different from
 * Git stash. Creating a shelf never touches the working tree or index. Applying
 * a shelf only applies the patch to the working tree and always keeps the
 * shelf, even when the apply fails.
 */
export class ShelfService implements vscode.Disposable {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly logger: Logger,
    private readonly store: ShelfStore,
    private readonly changelists: ChangelistService,
  ) {}

  list(): Promise<ShelfEntry[]> {
    return this.store.list();
  }

  async create(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const baseCommit = await entry.git.headCommit();
    if (!baseCommit) {
      void vscode.window.showInformationMessage(t('Shelf requires at least one commit in the repository.'));
      return;
    }

    const status = await entry.git.status();
    const candidates = status.changes.filter(
      (change) => !change.untracked && !change.ignored && !change.conflicted,
    );
    if (candidates.length === 0) {
      void vscode.window.showInformationMessage(
        t('No tracked changes to shelve. Untracked and conflicted files are not supported yet.'),
      );
      return;
    }

    const picked = await vscode.window.showQuickPick(
      candidates.map((change) => ({
        label: change.path,
        description: change.originalPath ? t('renamed from {0}', change.originalPath) : undefined,
        path: change.path,
      })),
      { canPickMany: true, placeHolder: t('Files to shelve') },
    );
    if (!picked || picked.length === 0) return;
    const paths = [...new Set(picked.map((item) => item.path))];

    const title = await vscode.window.showInputBox({
      title: t('Shelf name'),
      value: `Shelf ${new Date().toLocaleString()}`,
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : 'Name is required'),
    });
    if (!title) return;

    const patch = await entry.git.diffAgainstHead(paths);
    if (!patch.trim()) {
      void vscode.window.showInformationMessage(t('The selected files have no changes against HEAD.'));
      return;
    }
    const hasBinary = patch.includes('GIT binary patch');
    const metadata = await this.store.create({
      title: title.trim(),
      repoId: entry.identity.repoId,
      repositoryRoot: entry.identity.rootPath,
      baseCommit,
      includedPaths: paths,
      patch,
      hasBinary,
      ...(status.branch.head && status.branch.head !== '(detached)' ? { branch: status.branch.head } : {}),
    });
    this._onDidChange.fire();
    vscode.window.setStatusBarMessage(t("Shelf '{0}' created", metadata.title), 3000);
  }

  async apply(entry?: ShelfEntry): Promise<void> {
    const shelf = await this.pickShelf(entry);
    if (!shelf) return;
    const repo = this.registry.get(shelf.repoId as RepositoryId);
    if (!repo) {
      void vscode.window.showErrorMessage(t('The repository for this shelf is not open in this workspace.'));
      return;
    }
    const patch = await this.store.readPatch(shelf);
    const target = await this.chooseChangelist(shelf.repoId as RepositoryId);
    if (!target) return;

    const confirmation = await vscode.window.showWarningMessage(
      t("Apply shelf '{0}' to {1} and assign its files to '{2}'? The shelf is kept.", shelf.title, repo.identity.rootPath, target.name),
      { modal: true },
      t('Apply'),
    );
    if (confirmation !== t('Apply')) return;

    if (!(await this.applyWithFallback(repo, patch))) return;
    // Metadata assignment only happens after a successful apply.
    await this.changelists.assignFiles(shelf.repoId as RepositoryId, shelf.includedPaths, target.id);
    await this.refresh.refresh(repo.identity.repoId);
    void vscode.window.showInformationMessage(t("Shelf '{0}' applied to '{1}'. It was kept.", shelf.title, target.name));
  }

  /** Applies a single file from a shelf; the shelf is always kept. */
  async applyFile(entry?: ShelfEntry): Promise<void> {
    const shelf = await this.pickShelf(entry);
    if (!shelf) return;
    const repo = this.registry.get(shelf.repoId as RepositoryId);
    if (!repo) {
      void vscode.window.showErrorMessage(t('The repository for this shelf is not open in this workspace.'));
      return;
    }
    const file = await this.pickShelfFile(shelf);
    if (!file) return;
    const target = await this.chooseChangelist(shelf.repoId as RepositoryId);
    if (!target) return;

    const confirmation = await vscode.window.showWarningMessage(
      t("Apply '{0}' from shelf '{1}' to {2} and assign it to '{3}'? The shelf is kept.", file.path, shelf.title, repo.identity.rootPath, target.name),
      { modal: true },
      t('Apply'),
    );
    if (confirmation !== t('Apply')) return;

    if (!(await this.applyWithFallback(repo, file.patch))) return;
    await this.changelists.assignFiles(shelf.repoId as RepositoryId, [file.path], target.id);
    await this.refresh.refresh(repo.identity.repoId);
    void vscode.window.showInformationMessage(
      t("'{0}' applied from shelf '{1}' to '{2}'. The shelf was kept.", file.path, shelf.title, target.name),
    );
  }

  /** Imports an existing .patch file as a new shelf. */
  async importPatch(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: t('Import Patch'),
      filters: { [t('Patch file')]: ['patch', 'diff'] },
    });
    const file = picked?.[0];
    if (!file) return;

    let content: string;
    try {
      const bytes = await vscode.workspace.fs.readFile(file);
      if (bytes.byteLength > 5 * 1024 * 1024) {
        void vscode.window.showErrorMessage(t('Patch is too large (max 5 MB).'));
        return;
      }
      content = Buffer.from(bytes).toString('utf8');
    } catch (error) {
      this.fail(t('Cannot read patch'), error);
      return;
    }

    const files = splitPatchByFile(content);
    if (files.length === 0) {
      void vscode.window.showErrorMessage(t('The file does not contain an applicable Git patch.'));
      return;
    }

    const title = await vscode.window.showInputBox({
      title: t('Import Patch as Shelf'),
      prompt: t('Shelf name'),
      value: shelfTitleFromFileName(file.path),
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : 'Name is required'),
    });
    if (!title) return;

    const baseCommit = (await entry.git.headCommit()) ?? 'unknown';
    const status = await entry.git.status();
    try {
      await this.store.create({
        title: title.trim(),
        repoId: entry.identity.repoId,
        repositoryRoot: entry.identity.rootPath,
        baseCommit,
        includedPaths: files.map((item) => item.path),
        patch: content,
        hasBinary: content.includes('GIT binary patch'),
        source: 'imported',
        importedFrom: file.fsPath,
        ...(status.branch.head && status.branch.head !== '(detached)' ? { branch: status.branch.head } : {}),
      });
    } catch (error) {
      this.fail(t('Import patch failed'), error);
      return;
    }
    this._onDidChange.fire();
    void vscode.window.showInformationMessage(
      t("Imported {0} file(s) into shelf '{1}'.", files.length, title.trim()),
    );
  }

  /** Exports a shelf (or one file of it) as a .patch file. */
  async exportPatch(entry?: ShelfEntry): Promise<void> {
    const shelf = await this.pickShelf(entry);
    if (!shelf) return;
    const files = splitPatchByFile(await this.store.readPatch(shelf));
    if (files.length === 0) {
      void vscode.window.showInformationMessage(t('This shelf contains no applicable file changes.'));
      return;
    }

    let content: string;
    if (files.length === 1) {
      content = (files[0] as NamedFilePatch).patch;
    } else {
      const picked = await vscode.window.showQuickPick(
        [
          {
            label: t('All files'),
            description: t('{0} files', files.length),
            patch: files.map((file) => file.patch).join(''),
          },
          ...files.map((file) => ({ label: file.path, description: t('single file'), patch: file.patch })),
        ],
        { placeHolder: t("Export from shelf '{0}'", shelf.title) },
      );
      if (!picked) return;
      content = picked.patch;
    }

    const fileName = shelfPatchFileName(shelf.title, Date.now());
    const folder = vscode.workspace.workspaceFolders?.[0];
    const options: vscode.SaveDialogOptions = {
      filters: { [t('Patch file')]: ['patch', 'diff'] },
      saveLabel: t('Export Patch'),
      ...(folder ? { defaultUri: vscode.Uri.joinPath(folder.uri, fileName) } : {}),
    };
    const target = await vscode.window.showSaveDialog(options);
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(content, 'utf8'));
    void vscode.window.showInformationMessage(t('Shelf exported to {0}', target.fsPath));
  }

  async preview(entry?: ShelfEntry): Promise<void> {
    const shelf = await this.pickShelf(entry);
    if (!shelf) return;
    const file = await this.pickShelfFile(shelf);
    if (!file) return;
    const document = await vscode.workspace.openTextDocument({ language: 'diff', content: file.patch });
    await vscode.window.showTextDocument(document, { preview: true });
  }

  async remove(entry?: ShelfEntry): Promise<void> {
    const shelf = await this.pickShelf(entry);
    if (!shelf) return;
    const confirmation = await vscode.window.showWarningMessage(
      t("Delete shelf '{0}'? This cannot be undone.", shelf.title),
      { modal: true },
      t('Delete'),
    );
    if (confirmation !== t('Delete')) return;
    await this.store.delete(shelf);
    this._onDidChange.fire();
    vscode.window.setStatusBarMessage(t('Shelf deleted'), 3000);
  }

  /**
   * Applies a patch, offering a 3-way merge when it no longer applies cleanly.
   * The shelf is never deleted.
   */
  private async applyWithFallback(repo: RegisteredRepository, patch: string): Promise<boolean> {
    try {
      await repo.git.applyPatch(patch);
      return true;
    } catch (error) {
      if (!/\nindex [0-9a-f]+\.\.[0-9a-f]+/.test(patch)) {
        this.fail(t('Apply shelf failed (the shelf was kept)'), error);
        return false;
      }
      const answer = await vscode.window.showWarningMessage(
        t('The patch does not apply cleanly. Try a 3-way merge? Conflict markers may be left in the files.'),
        { modal: true },
        t('Apply 3-way'),
      );
      if (answer !== t('Apply 3-way')) {
        this.fail(t('Apply shelf failed (the shelf was kept)'), error);
        return false;
      }
      try {
        await repo.git.applyPatch(patch, { threeWay: true });
        return true;
      } catch (mergeError) {
        this.fail(t('3-way apply failed (the shelf was kept); resolve any conflict markers manually'), mergeError);
        return false;
      }
    }
  }

  private async chooseChangelist(repoId: RepositoryId): Promise<ChangelistRecord | undefined> {
    const state = this.changelists.get(repoId);
    const picked = await vscode.window.showQuickPick(
      state.lists.map((list) => ({
        label: list.name,
        description: list.isDefault ? t('default') : list.id === state.activeId ? t('active') : undefined,
        list,
      })),
      { placeHolder: t('Assign the restored files to changelist') },
    );
    return picked?.list;
  }

  private async pickShelfFile(shelf: ShelfEntry): Promise<NamedFilePatch | undefined> {
    const files = splitPatchByFile(await this.store.readPatch(shelf));
    if (files.length === 0) {
      void vscode.window.showInformationMessage(t('This shelf contains no applicable file changes.'));
      return undefined;
    }
    if (files.length === 1) return files[0];
    const picked = await vscode.window.showQuickPick(
      files.map((file) => ({ label: file.path, description: t('changed file'), file })),
      { placeHolder: t("File from shelf '{0}'", shelf.title) },
    );
    return picked?.file;
  }

  private async pickShelf(entry?: ShelfEntry): Promise<ShelfEntry | undefined> {
    if (entry) return entry;
    const all = await this.store.list();
    if (all.length === 0) {
      void vscode.window.showInformationMessage(t('No shelves.'));
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      all.map((shelf) => ({
        label: shelf.title,
        description: t('{0} file(s)', shelf.includedPaths.length),
        detail: shelf.repositoryRoot,
        shelf,
      })),
      { placeHolder: t('Select shelf') },
    );
    return picked?.shelf;
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    void vscode.window.showErrorMessage(t('{0}: {1}', title, error instanceof Error ? error.message : String(error)));
  }

  dispose(): void {
    this._onDidChange.dispose();
  }
}
