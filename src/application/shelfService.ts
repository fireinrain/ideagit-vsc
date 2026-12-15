import * as vscode from 'vscode';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import { ShelfStore, shelfPatchFileName, shelfTitleFromFileName, type ShelfEntry } from '../persistence/shelfStore';
import { pickRepository } from './repositoryPicker';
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
      void vscode.window.showInformationMessage('Shelf requires at least one commit in the repository.');
      return;
    }

    const status = await entry.git.status();
    const candidates = status.changes.filter(
      (change) => !change.untracked && !change.ignored && !change.conflicted,
    );
    if (candidates.length === 0) {
      void vscode.window.showInformationMessage(
        'No tracked changes to shelve. Untracked and conflicted files are not supported yet.',
      );
      return;
    }

    const picked = await vscode.window.showQuickPick(
      candidates.map((change) => ({
        label: change.path,
        description: change.originalPath ? `renamed from ${change.originalPath}` : undefined,
        path: change.path,
      })),
      { canPickMany: true, placeHolder: 'Files to shelve' },
    );
    if (!picked || picked.length === 0) return;
    const paths = [...new Set(picked.map((item) => item.path))];

    const title = await vscode.window.showInputBox({
      title: 'Shelf name',
      value: `Shelf ${new Date().toLocaleString()}`,
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : 'Name is required'),
    });
    if (!title) return;

    const patch = await entry.git.diffAgainstHead(paths);
    if (!patch.trim()) {
      void vscode.window.showInformationMessage('The selected files have no changes against HEAD.');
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
    vscode.window.setStatusBarMessage(`Shelf '${metadata.title}' created`, 3000);
  }

  async apply(entry?: ShelfEntry): Promise<void> {
    const shelf = await this.pickShelf(entry);
    if (!shelf) return;
    const repo = this.registry.get(shelf.repoId as RepositoryId);
    if (!repo) {
      void vscode.window.showErrorMessage('The repository for this shelf is not open in this workspace.');
      return;
    }
    const patch = await this.store.readPatch(shelf);
    const target = await this.chooseChangelist(shelf.repoId as RepositoryId);
    if (!target) return;

    const confirmation = await vscode.window.showWarningMessage(
      `Apply shelf '${shelf.title}' to ${repo.identity.rootPath} and assign its files to '${target.name}'? The shelf is kept.`,
      { modal: true },
      'Apply',
    );
    if (confirmation !== 'Apply') return;

    try {
      await repo.git.applyPatch(patch);
    } catch (error) {
      // The shelf is never deleted on failure.
      this.fail('Apply shelf failed (the shelf was kept)', error);
      return;
    }
    // Metadata assignment only happens after a successful apply.
    await this.changelists.assignFiles(shelf.repoId as RepositoryId, shelf.includedPaths, target.id);
    await this.refresh.refresh(repo.identity.repoId);
    void vscode.window.showInformationMessage(`Shelf '${shelf.title}' applied to '${target.name}'. It was kept.`);
  }

  /** Applies a single file from a shelf; the shelf is always kept. */
  async applyFile(entry?: ShelfEntry): Promise<void> {
    const shelf = await this.pickShelf(entry);
    if (!shelf) return;
    const repo = this.registry.get(shelf.repoId as RepositoryId);
    if (!repo) {
      void vscode.window.showErrorMessage('The repository for this shelf is not open in this workspace.');
      return;
    }
    const file = await this.pickShelfFile(shelf);
    if (!file) return;
    const target = await this.chooseChangelist(shelf.repoId as RepositoryId);
    if (!target) return;

    const confirmation = await vscode.window.showWarningMessage(
      `Apply '${file.path}' from shelf '${shelf.title}' to ${repo.identity.rootPath} and assign it to '${target.name}'? The shelf is kept.`,
      { modal: true },
      'Apply',
    );
    if (confirmation !== 'Apply') return;

    try {
      await repo.git.applyPatch(file.patch);
    } catch (error) {
      this.fail('Apply shelf file failed (the shelf was kept)', error);
      return;
    }
    await this.changelists.assignFiles(shelf.repoId as RepositoryId, [file.path], target.id);
    await this.refresh.refresh(repo.identity.repoId);
    void vscode.window.showInformationMessage(
      `'${file.path}' applied from shelf '${shelf.title}' to '${target.name}'. The shelf was kept.`,
    );
  }

  /** Imports an existing .patch file as a new shelf. */
  async importPatch(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: 'Import Patch',
      filters: { 'Patch file': ['patch', 'diff'] },
    });
    const file = picked?.[0];
    if (!file) return;

    let content: string;
    try {
      const bytes = await vscode.workspace.fs.readFile(file);
      if (bytes.byteLength > 5 * 1024 * 1024) {
        void vscode.window.showErrorMessage('Patch is too large (max 5 MB).');
        return;
      }
      content = Buffer.from(bytes).toString('utf8');
    } catch (error) {
      this.fail('Cannot read patch', error);
      return;
    }

    const files = splitPatchByFile(content);
    if (files.length === 0) {
      void vscode.window.showErrorMessage('The file does not contain an applicable Git patch.');
      return;
    }

    const title = await vscode.window.showInputBox({
      title: 'Import Patch as Shelf',
      prompt: 'Shelf name',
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
      this.fail('Import patch failed', error);
      return;
    }
    this._onDidChange.fire();
    void vscode.window.showInformationMessage(
      `Imported ${files.length} file(s) into shelf '${title.trim()}'.`,
    );
  }

  /** Exports a shelf (or one file of it) as a .patch file. */
  async exportPatch(entry?: ShelfEntry): Promise<void> {
    const shelf = await this.pickShelf(entry);
    if (!shelf) return;
    const files = splitPatchByFile(await this.store.readPatch(shelf));
    if (files.length === 0) {
      void vscode.window.showInformationMessage('This shelf contains no applicable file changes.');
      return;
    }

    let content: string;
    if (files.length === 1) {
      content = (files[0] as NamedFilePatch).patch;
    } else {
      const picked = await vscode.window.showQuickPick(
        [
          {
            label: 'All files',
            description: `${files.length} files`,
            patch: files.map((file) => file.patch).join(''),
          },
          ...files.map((file) => ({ label: file.path, description: 'single file', patch: file.patch })),
        ],
        { placeHolder: `Export from shelf '${shelf.title}'` },
      );
      if (!picked) return;
      content = picked.patch;
    }

    const fileName = shelfPatchFileName(shelf.title, Date.now());
    const folder = vscode.workspace.workspaceFolders?.[0];
    const options: vscode.SaveDialogOptions = {
      filters: { 'Patch file': ['patch', 'diff'] },
      saveLabel: 'Export Patch',
      ...(folder ? { defaultUri: vscode.Uri.joinPath(folder.uri, fileName) } : {}),
    };
    const target = await vscode.window.showSaveDialog(options);
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(content, 'utf8'));
    void vscode.window.showInformationMessage(`Shelf exported to ${target.fsPath}`);
  }

  async preview(entry?: ShelfEntry): Promise<void> {    const shelf = await this.pickShelf(entry);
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
      `Delete shelf '${shelf.title}'? This cannot be undone.`,
      { modal: true },
      'Delete',
    );
    if (confirmation !== 'Delete') return;
    await this.store.delete(shelf);
    this._onDidChange.fire();
    vscode.window.setStatusBarMessage('Shelf deleted', 3000);
  }

  private async chooseChangelist(repoId: RepositoryId): Promise<ChangelistRecord | undefined> {
    const state = this.changelists.get(repoId);
    const picked = await vscode.window.showQuickPick(
      state.lists.map((list) => ({
        label: list.name,
        description: list.isDefault ? 'default' : list.id === state.activeId ? 'active' : undefined,
        list,
      })),
      { placeHolder: 'Assign the restored files to changelist' },
    );
    return picked?.list;
  }

  private async pickShelfFile(shelf: ShelfEntry): Promise<NamedFilePatch | undefined> {
    const files = splitPatchByFile(await this.store.readPatch(shelf));
    if (files.length === 0) {
      void vscode.window.showInformationMessage('This shelf contains no applicable file changes.');
      return undefined;
    }
    if (files.length === 1) return files[0];
    const picked = await vscode.window.showQuickPick(
      files.map((file) => ({ label: file.path, description: 'changed file', file })),
      { placeHolder: `File from shelf '${shelf.title}'` },
    );
    return picked?.file;
  }

  private async pickShelf(entry?: ShelfEntry): Promise<ShelfEntry | undefined> {
    if (entry) return entry;
    const all = await this.store.list();
    if (all.length === 0) {
      void vscode.window.showInformationMessage('No shelves.');
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      all.map((shelf) => ({
        label: shelf.title,
        description: `${shelf.includedPaths.length} file(s)`,
        detail: shelf.repositoryRoot,
        shelf,
      })),
      { placeHolder: 'Select shelf' },
    );
    return picked?.shelf;
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    void vscode.window.showErrorMessage(`${title}: ${error instanceof Error ? error.message : String(error)}`);
  }

  dispose(): void {
    this._onDidChange.dispose();
  }
}
