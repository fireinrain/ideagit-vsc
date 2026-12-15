import * as vscode from 'vscode';
import type { RefreshCoordinator } from '../application/refreshCoordinator';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { RepositoryId } from '../domain/repository/repositoryId';
import { headLabel } from '../domain/repository/headState';
import { operationLabel } from '../domain/operation/operationState';
import type { RepositorySnapshot } from '../domain/repository/repositorySnapshot';

/**
 * Status bar branch widget: current branch plus operation state.
 * ahead/behind is only shown when Git actually reports it.
 */
export class StatusBarController implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private selectedRepoId: RepositoryId | undefined;

  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
  ) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.item.command = 'ideagit.toggleLog';
    this.item.name = 'IdeaGit';
    this.disposables.push(
      this.refresh.onDidSnapshot((snapshot) => {
        if (!this.selectedRepoId || snapshot.repoId === this.selectedRepoId) this.render(snapshot);
      }),
      this.registry.onDidChange(() => this.ensureSelection()),
    );
    this.ensureSelection();
  }

  setRepository(repoId: RepositoryId): void {
    this.selectedRepoId = repoId;
    const snapshot = this.refresh.getSnapshot(repoId);
    if (snapshot) this.render(snapshot);
  }

  private ensureSelection(): void {
    const all = this.registry.all();
    if (!this.selectedRepoId || !this.registry.get(this.selectedRepoId)) {
      this.selectedRepoId = all[0]?.identity.repoId;
    }
    if (!this.selectedRepoId) {
      this.item.text = '$(git-branch) IdeaGit';
      this.item.tooltip = 'No Git repository found';
      this.item.show();
      return;
    }
    const snapshot = this.refresh.getSnapshot(this.selectedRepoId);
    if (snapshot) this.render(snapshot);
    else {
      this.item.text = '$(git-branch) Loading…';
      this.item.show();
    }
  }

  private render(snapshot: RepositorySnapshot): void {
    const head = snapshot.head.kind === 'unknown' ? 'HEAD unknown' : headLabel(snapshot.head);
    const operation = operationLabel(snapshot.operation);
    // StatusBarItem only supports text and codicons, not custom images.
    this.item.text = `$(git-branch) ${head}${operation ? ` · ${operation}` : ''}`;
    this.item.tooltip = [
      snapshot.rootPath,
      `kind: ${snapshot.kind}`,
      operation ? `operation: ${operation}` : undefined,
    ]
      .filter((line): line is string => Boolean(line))
      .join('\n');
    this.item.show();
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
    this.item.dispose();
  }
}
