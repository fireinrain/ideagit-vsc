import * as vscode from 'vscode';
import * as path from 'node:path';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { RefreshCoordinator } from '../application/refreshCoordinator';
import type { WorktreeItem, WorktreeService } from '../application/worktreeService';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { Logger } from '../common/logger';

type IconPath = { light: vscode.Uri; dark: vscode.Uri };

export class WorktreeNode extends vscode.TreeItem {
  constructor(
    readonly worktree: WorktreeItem,
    iconPath: IconPath,
  ) {
    const label = worktree.branch
      ? worktree.branch
      : worktree.detached
        ? `detached @ ${worktree.ref.slice(0, 8)}`
        : worktree.ref.slice(0, 8) || path.basename(worktree.path);
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = worktree.path;
    this.tooltip = [
      worktree.path,
      worktree.branch ? `branch: ${worktree.branch}` : worktree.detached ? 'detached HEAD' : `HEAD: ${worktree.ref}`,
      worktree.main ? 'main worktree' : 'linked worktree',
      worktree.locked ? 'locked' : undefined,
      worktree.prunable ? 'prunable' : undefined,
    ]
      .filter((line): line is string => Boolean(line))
      .join('\n');
    this.contextValue = worktree.main
      ? 'ideagit.worktreeMain'
      : worktree.locked
        ? 'ideagit.worktreeLocked'
        : 'ideagit.worktree';
    this.iconPath = iconPath;
  }
}

export class WorktreeRepositoryNode extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    label: string,
    iconPath: IconPath,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'ideagit.worktreeRepository';
    this.iconPath = iconPath;
  }
}

export class WorktreeTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly disposables: vscode.Disposable[] = [];
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly signatures = new Map<string, string>();

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly worktreeService: WorktreeService,
    refresh: RefreshCoordinator,
    private readonly logger: Logger,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.disposables.push(
      this.registry.onDidChange(() => this.refresh()),
      refresh.onDidSnapshot((snapshot) => {
        // Only reload when worktree-relevant data changed. Unrelated Git
        // commands also fire snapshots and would otherwise make the view
        // flicker with its loading indicator.
        const signature =
          snapshot.worktrees.map((worktree) => `${worktree.path}|${worktree.ref}|${worktree.main}|${worktree.detached}`).join(';') +
          `#${snapshot.head.kind === 'attached' ? snapshot.head.branchName : snapshot.head.kind}`;
        if (this.signatures.get(snapshot.repoId) === signature) return;
        this.signatures.set(snapshot.repoId, signature);
        this.scheduleReload();
      }),
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  private scheduleReload(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => this.refresh(), 500);
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (element instanceof WorktreeRepositoryNode) return this.worktreeNodes(element.repoId);
    if (element) return [];
    const repos = this.registry.all();
    if (repos.length > 1) {
      return repos.map(
        (entry) =>
          new WorktreeRepositoryNode(
            entry.identity.repoId,
            path.basename(entry.identity.rootPath) || entry.identity.rootPath,
            this.icon('git'),
          ),
      );
    }
    return this.worktreeNodes(repos[0]?.identity.repoId);
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  private async worktreeNodes(repoId?: RepositoryId): Promise<WorktreeNode[]> {
    if (!repoId) return [];
    try {
      const worktrees = await this.worktreeService.list(repoId);
      return worktrees.map((worktree) => new WorktreeNode(worktree, this.icon('branch')));
    } catch (error) {
      this.logger.error(`Failed to list worktrees for ${repoId}`, error);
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
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    for (const disposable of this.disposables) disposable.dispose();
    this._onDidChangeTreeData.dispose();
  }
}
