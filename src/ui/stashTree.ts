import * as vscode from 'vscode';
import * as path from 'node:path';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { RefreshCoordinator } from '../application/refreshCoordinator';
import type { StashEntry, StashService } from '../application/stashService';
import type { FileChangeEntry } from '../domain/commit/commit';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { Logger } from '../common/logger';

export class StashNode extends vscode.TreeItem {
  constructor(
    readonly stash: StashEntry,
    iconPath: { light: vscode.Uri; dark: vscode.Uri },
  ) {
    super(stash.selector, vscode.TreeItemCollapsibleState.Collapsed);
    this.description = stash.message;
    this.tooltip = [stash.selector, stash.message, stash.date]
      .filter((line): line is string => Boolean(line))
      .join('\n');
    this.contextValue = 'ideagit.stash';
    this.iconPath = iconPath;
  }
}

export class StashFileNode extends vscode.TreeItem {
  constructor(
    readonly stash: StashEntry,
    readonly change: FileChangeEntry,
    iconPath: { light: vscode.Uri; dark: vscode.Uri },
  ) {
    super(change.path, vscode.TreeItemCollapsibleState.None);
    this.description = change.status;
    this.tooltip = change.originalPath ? `${change.originalPath} → ${change.path}` : change.path;
    this.contextValue = 'ideagit.stashFile';
    this.iconPath = iconPath;
  }
}

export class StashRepositoryNode extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    label: string,
    iconPath: { light: vscode.Uri; dark: vscode.Uri },
  ) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'ideagit.stashRepository';
    this.iconPath = iconPath;
  }
}

/**
 * Native TreeView for Git stashes. Stash entries are Git objects, so the tree
 * is rebuilt from `git stash list`; it never keeps authoritative state.
 */
export class StashTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly disposables: vscode.Disposable[] = [];
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly stashService: StashService,
    refresh: RefreshCoordinator,
    private readonly logger: Logger,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.disposables.push(
      this.registry.onDidChange(() => this.refresh()),
      refresh.onDidSnapshot(() => this.scheduleReload()),
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  private scheduleReload(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => this.refresh(), 300);
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (element instanceof StashRepositoryNode) return this.stashNodes(element.repoId);
    if (element instanceof StashNode) return this.fileNodes(element.stash);
    if (element) return [];
    const repos = this.registry.all();
    if (repos.length > 1) {
      return repos.map(
        (entry) =>
          new StashRepositoryNode(
            entry.identity.repoId,
            path.basename(entry.identity.rootPath) || entry.identity.rootPath,
            this.icon('git'),
          ),
      );
    }
    return this.stashNodes(repos[0]?.identity.repoId);
  }

  private async fileNodes(stash: StashEntry): Promise<StashFileNode[]> {
    try {
      const files = await this.stashService.files(stash.repoId, stash.selector);
      return files.map((change) => new StashFileNode(stash, change, this.icon('diff')));
    } catch (error) {
      this.logger.error(`Failed to read stash ${stash.selector}`, error);
      return [];
    }
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  private async stashNodes(repoId?: RepositoryId): Promise<StashNode[]> {
    if (!repoId) return [];
    try {
      const stashes = await this.stashService.list(repoId);
      return stashes.map((stash) => new StashNode(stash, this.icon('unshelve')));
    } catch (error) {
      this.logger.error(`Failed to list stashes for ${repoId}`, error);
      return [];
    }
  }

  private icon(name: string): { light: vscode.Uri; dark: vscode.Uri } {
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
