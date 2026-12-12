import * as vscode from 'vscode';
import * as path from 'node:path';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { RefreshCoordinator } from '../application/refreshCoordinator';
import type { RefSummary } from '../domain/repository/repositorySnapshot';
import type { RepositoryId } from '../domain/repository/repositoryId';

type IconPath = { light: vscode.Uri; dark: vscode.Uri };
export type BranchGroupKind = 'branch' | 'remote' | 'tag';

export class BranchNode extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    readonly ref: RefSummary,
    current: boolean,
    iconPath: IconPath,
  ) {
    super(ref.shortName, vscode.TreeItemCollapsibleState.None);
    const parts: string[] = [];
    if (current) parts.push('HEAD');
    if (ref.upstream) parts.push(`→ ${ref.upstream}`);
    if (ref.kind === 'remote') parts.push('remote');
    if (ref.kind === 'tag') parts.push('tag');
    if (typeof ref.ahead === 'number' || typeof ref.behind === 'number') {
      parts.push(`↑${ref.ahead ?? 0} ↓${ref.behind ?? 0}`);
    }
    this.description = parts.join(' · ');
    this.tooltip = [ref.name, ref.commit, ref.upstream ? `upstream: ${ref.upstream}` : undefined]
      .filter((line): line is string => Boolean(line))
      .join('\n');
    this.contextValue =
      ref.kind === 'branch' ? 'ideagit.branchLocal' : ref.kind === 'remote' ? 'ideagit.branchRemote' : 'ideagit.branchTag';
    this.iconPath = iconPath;
  }
}

export class BranchGroupNode extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    readonly groupKind: BranchGroupKind,
    label: string,
    count: number,
  ) {
    super(`${label} (${count})`, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'ideagit.branchGroup';
  }
}

export class BranchRepositoryNode extends vscode.TreeItem {
  constructor(
    readonly repoId: RepositoryId,
    label: string,
    iconPath: IconPath,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'ideagit.branchRepository';
    this.iconPath = iconPath;
  }
}

/**
 * Branch tree backed by RepositorySnapshot refs. Selecting a branch never
 * checks it out; checkout is an explicit inline action.
 */
export class BranchTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refreshCoordinator: RefreshCoordinator,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.disposables.push(
      this.registry.onDidChange(() => this.refresh()),
      this.refreshCoordinator.onDidSnapshot(() => this.refresh()),
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (element instanceof BranchGroupNode) return this.branchNodes(element.repoId, element.groupKind);
    if (element instanceof BranchRepositoryNode) return this.groupNodes(element.repoId);
    if (element) return [];
    const repos = this.registry.all();
    if (repos.length > 1) {
      return repos.map(
        (entry) =>
          new BranchRepositoryNode(
            entry.identity.repoId,
            path.basename(entry.identity.rootPath) || entry.identity.rootPath,
            this.icon('git'),
          ),
      );
    }
    return this.groupNodes(repos[0]?.identity.repoId);
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  private groupNodes(repoId?: RepositoryId): vscode.TreeItem[] {
    if (!repoId) return [];
    const refs = this.refreshCoordinator.getSnapshot(repoId)?.refs ?? [];
    const groups: vscode.TreeItem[] = [
      new BranchGroupNode(repoId, 'branch', 'Local Branches', refs.filter((ref) => ref.kind === 'branch').length),
    ];
    const remote = refs.filter((ref) => ref.kind === 'remote').length;
    if (remote > 0) groups.push(new BranchGroupNode(repoId, 'remote', 'Remote Branches', remote));
    const tags = refs.filter((ref) => ref.kind === 'tag').length;
    if (tags > 0) groups.push(new BranchGroupNode(repoId, 'tag', 'Tags', tags));
    return groups;
  }

  private branchNodes(repoId: RepositoryId, kind: BranchGroupKind): BranchNode[] {
    const snapshot = this.refreshCoordinator.getSnapshot(repoId);
    const currentBranch = snapshot?.head.kind === 'attached' ? snapshot.head.branchName : undefined;
    const iconName = kind === 'remote' ? 'fetch' : kind === 'tag' ? 'tag' : 'branch';
    return (snapshot?.refs ?? [])
      .filter((ref) => ref.kind === kind)
      .map((ref) => new BranchNode(repoId, ref, ref.shortName === currentBranch, this.icon(iconName)));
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
