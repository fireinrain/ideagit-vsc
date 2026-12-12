import * as vscode from 'vscode';
import * as path from 'node:path';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { RefreshCoordinator } from '../application/refreshCoordinator';
import type { ChangelistService } from '../application/changelistService';
import type { Logger } from '../common/logger';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { FileChange } from '../domain/status/fileChange';
import { listIdForPath, type ChangelistRecord } from '../domain/changelist/changelistState';
import { changeKindLetter } from '../domain/status/changeGroups';

type IconPath = { light: vscode.Uri; dark: vscode.Uri };

export class ChangelistFileNode extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    readonly listId: string,
    readonly change: FileChange,
    iconPath: IconPath,
  ) {
    super(change.path, vscode.TreeItemCollapsibleState.None);
    this.description = statusLabel(change);
    this.tooltip = [
      change.originalPath ? `${change.originalPath} → ${change.path}` : change.path,
      `status: ${statusLabel(change)}`,
    ].join('\n');
    this.contextValue = 'ideagit.changelistFile';
    this.iconPath = iconPath;
  }
}

export class ChangelistNode extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    readonly list: ChangelistRecord,
    fileCount: number,
    active: boolean,
    iconPath: IconPath,
  ) {
    super(list.name, vscode.TreeItemCollapsibleState.Collapsed);
    const parts = [`${fileCount} file(s)`];
    if (list.isDefault) parts.push('default');
    if (active) parts.push('active');
    this.description = parts.join(' · ');
    this.contextValue = list.isDefault ? 'ideagit.changelistDefault' : 'ideagit.changelist';
    this.iconPath = iconPath;
  }
}

export class ChangelistRepositoryNode extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    label: string,
    iconPath: IconPath,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'ideagit.changelistRepository';
    this.iconPath = iconPath;
  }
}

/**
 * IDE-style Local Changes grouping. Changelists and assignments are plugin
 * metadata; the file contents under them come from `git status`.
 */
export class ChangelistTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly statusCache = new Map<RepositoryId, FileChange[]>();
  private readonly signatures = new Map<RepositoryId, string>();
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly changelistService: ChangelistService,
    refresh: RefreshCoordinator,
    private readonly logger: Logger,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.disposables.push(
      this.registry.onDidChange(() => this.refresh()),
      this.changelistService.onDidChange(() => this.refresh()),
      refresh.onDidSnapshot((snapshot) => {
        // Reloading runs `git status`; doing that for every snapshot (which
        // our own Git commands also trigger) makes the view's loading
        // indicator flicker. Only reload when the change summary moved.
        const commit =
          snapshot.head.kind === 'attached' || snapshot.head.kind === 'detached'
            ? snapshot.head.commit
            : snapshot.head.kind;
        const signature = `${snapshot.changes.index}|${snapshot.changes.workingTree}|${snapshot.changes.untracked}|${snapshot.changes.merge}|${commit}|${snapshot.operation.kind}`;
        if (this.signatures.get(snapshot.repoId) === signature) return;
        this.signatures.set(snapshot.repoId, signature);
        this.scheduleReload();
      }),
    );
  }

  refresh(): void {
    this.statusCache.clear();
    this._onDidChangeTreeData.fire(undefined);
  }

  private scheduleReload(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => this.refresh(), 500);
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (element instanceof ChangelistNode) return this.fileNodes(element);
    if (element instanceof ChangelistRepositoryNode) return this.listNodes(element.repoId);
    if (element) return [];
    const repos = this.registry.all();
    if (repos.length > 1) {
      return repos.map(
        (entry) =>
          new ChangelistRepositoryNode(
            entry.identity.repoId,
            path.basename(entry.identity.rootPath) || entry.identity.rootPath,
            this.icon('git'),
          ),
      );
    }
    return this.listNodes(repos[0]?.identity.repoId);
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  private async changesFor(repoId: RepositoryId): Promise<FileChange[]> {
    const cached = this.statusCache.get(repoId);
    if (cached) return cached;
    const entry = this.registry.get(repoId);
    if (!entry) return [];
    try {
      const status = await entry.git.status();
      const changes = status.changes.filter((change) => !change.ignored);
      this.statusCache.set(repoId, changes);
      // Rename migration is metadata-only; it never runs a Git command.
      await this.changelistService.syncAssignments(repoId, changes);
      return changes;
    } catch (error) {
      this.logger.error(`Failed to read changes for ${repoId}`, error);
      return [];
    }
  }

  private async listNodes(repoId?: RepositoryId): Promise<vscode.TreeItem[]> {
    if (!repoId) return [];
    const state = this.changelistService.get(repoId);
    const changes = await this.changesFor(repoId);
    return state.lists.map((list) => {
      const count = changes.filter((change) => listIdForPath(state, change.path) === list.id).length;
      return new ChangelistNode(repoId, list, count, state.activeId === list.id, this.icon('changes'));
    });
  }

  private async fileNodes(node: ChangelistNode): Promise<vscode.TreeItem[]> {
    const state = this.changelistService.get(node.repoId);
    const changes = await this.changesFor(node.repoId);
    return changes
      .filter((change) => listIdForPath(state, change.path) === node.list.id)
      .map((change) => new ChangelistFileNode(node.repoId, node.list.id, change, this.icon('diff')));
  }

  private icon(name: string): IconPath {
    return {
      light: vscode.Uri.joinPath(this.extensionUri, 'resources', 'icons', `${name}.svg`),
      dark: vscode.Uri.joinPath(this.extensionUri, 'resources', 'icons', `${name}_dark.svg`),
    };
  }

  dispose(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    for (const disposable of this.disposables) disposable.dispose();
    this._onDidChangeTreeData.dispose();
  }
}

function statusLabel(change: FileChange): string {
  if (change.conflicted) return 'U';
  if (change.untracked) return '?';
  return changeKindLetter(change.indexStatus) || changeKindLetter(change.worktreeStatus);
}
