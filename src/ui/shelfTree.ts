import * as vscode from 'vscode';
import * as path from 'node:path';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { ShelfService } from '../application/shelfService';
import type { ShelfEntry } from '../persistence/shelfStore';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { Logger } from '../common/logger';

type IconPath = { light: vscode.Uri; dark: vscode.Uri };

export class ShelfNode extends vscode.TreeItem {
  constructor(
    readonly shelf: ShelfEntry,
    iconPath: IconPath,
  ) {
    super(shelf.title, vscode.TreeItemCollapsibleState.None);
    this.description = `${shelf.includedPaths.length} file(s) · ${new Date(shelf.createdAt).toLocaleString()}`;
    this.tooltip = [
      shelf.title,
      `repository: ${shelf.repositoryRoot}`,
      shelf.branch ? `branch: ${shelf.branch}` : undefined,
      `base: ${shelf.baseCommit.slice(0, 8)}`,
      ...shelf.includedPaths,
    ]
      .filter((line): line is string => Boolean(line))
      .join('\n');
    this.contextValue = 'ideagit.shelf';
    this.iconPath = iconPath;
  }
}

export class ShelfRepositoryNode extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    label: string,
    iconPath: IconPath,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'ideagit.shelfRepository';
    this.iconPath = iconPath;
  }
}

export class ShelfTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly shelfService: ShelfService,
    private readonly logger: Logger,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.disposables.push(
      this.registry.onDidChange(() => this.refresh()),
      this.shelfService.onDidChange(() => this.refresh()),
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (element instanceof ShelfRepositoryNode) {
      const shelves = await this.load();
      return shelves
        .filter((shelf) => shelf.repoId === element.repoId)
        .map((shelf) => new ShelfNode(shelf, this.icon('shelve')));
    }
    if (element) return [];

    const shelves = await this.load();
    const repos = this.registry.all();
    if (repos.length > 1) {
      return repos.map(
        (entry) =>
          new ShelfRepositoryNode(
            entry.identity.repoId,
            path.basename(entry.identity.rootPath) || entry.identity.rootPath,
            this.icon('git'),
          ),
      );
    }
    const onlyRepo = repos[0]?.identity.repoId;
    return shelves
      .filter((shelf) => !onlyRepo || shelf.repoId === onlyRepo)
      .map((shelf) => new ShelfNode(shelf, this.icon('shelve')));
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  private async load(): Promise<ShelfEntry[]> {
    try {
      return await this.shelfService.list();
    } catch (error) {
      this.logger.error('Failed to list shelves', error);
      return [];
    }
  }

  private icon(name: string): IconPath {
    return {
      light: vscode.Uri.joinPath(this.extensionUri, 'resources', 'icons', `${name}.svg`),
      dark: vscode.Uri.joinPath(this.extensionUri, 'resources', 'icons', `${name}_dark.svg`),
    };
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
    this._onDidChangeTreeData.dispose();
  }
}
