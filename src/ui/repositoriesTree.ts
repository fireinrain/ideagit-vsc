import * as vscode from 'vscode';
import * as path from 'node:path';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { RefreshCoordinator } from '../application/refreshCoordinator';
import type { RepositoryId } from '../domain/repository/repositoryId';
import { headLabel } from '../domain/repository/headState';
import { operationLabel } from '../domain/operation/operationState';

export class RepositoryTreeItem extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    label: string,
    description: string,
    tooltip: string,
    iconPath: vscode.Uri,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.tooltip = tooltip;
    this.contextValue = 'ideagit.repository';
    this.iconPath = iconPath;
    this.command = { command: 'ideagit.openLog', title: 'Open Git Log', arguments: [repoId] };
  }
}

export class RepositoriesTreeProvider implements vscode.TreeDataProvider<RepositoryTreeItem>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<RepositoryTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.disposables.push(
      this.registry.onDidChange(() => this.refreshTree()),
      this.refresh.onDidSnapshot(() => this.refreshTree()),
    );
  }

  refreshTree(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getChildren(): RepositoryTreeItem[] {
    return this.registry.all().map((entry) => {
      const snapshot = this.refresh.getSnapshot(entry.identity.repoId);
      const head = snapshot && snapshot.head.kind !== 'unknown' ? headLabel(snapshot.head) : 'HEAD unknown';
      const operation = snapshot ? operationLabel(snapshot.operation) : '';
      const description = operation ? `${head} · ${operation}` : head;
      const tooltip = [
        entry.identity.rootPath,
        `git dir: ${entry.identity.gitDir}`,
        `common dir: ${entry.identity.commonGitDir}`,
        `kind: ${entry.identity.kind}`,
      ].join('\n');
      return new RepositoryTreeItem(
        entry.identity.repoId,
        path.basename(entry.identity.rootPath) || entry.identity.rootPath,
        description,
        tooltip,
        vscode.Uri.joinPath(this.extensionUri, 'resources', 'icons', 'git.svg'),
      );
    });
  }

  getTreeItem(element: RepositoryTreeItem): vscode.TreeItem {
    return element;
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
    this._onDidChangeTreeData.dispose();
  }
}
