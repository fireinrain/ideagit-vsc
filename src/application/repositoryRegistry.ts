import * as vscode from 'vscode';
import * as path from 'node:path';
import { detectRepositoryKind, resolveRepositoryIdentity } from '../git/identity';
import { GitRepository } from '../git/gitRepository';
import { makeRepositoryId, type RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryIdentity } from '../git/repositoryIdentity';
import type { GitRunner } from '../git/gitRunner';
import type { Logger } from '../common/logger';
import { isPathInside } from '../common/pathSafety';
import { t } from '../common/i18n';

export interface RegisteredRepository {
  identity: RepositoryIdentity;
  git: GitRepository;
}

/**
 * Discovers Git repositories from the workspace folders using Git itself
 * (`rev-parse`), without the built-in Git extension. Repository ids are stable
 * and the webview only ever receives ids, never paths it can choose.
 */
export class RepositoryRegistry implements vscode.Disposable {
  private readonly entries = new Map<RepositoryId, RegisteredRepository>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;

  constructor(
    private readonly runner: GitRunner,
    private readonly logger: Logger,
  ) {}

  async initialize(): Promise<void> {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      await this.discover(folder.uri.fsPath);
    }
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders((event) => {
        for (const folder of event.added) void this.discover(folder.uri.fsPath);
        for (const folder of event.removed) this.unregisterRoot(folder.uri.fsPath);
      }),
    );
  }

  /**
   * Initializes a Git repository in the first workspace folder and registers
   * it. Git itself validates the branch name.
   */
  async initializeRepository(defaultBranch: string): Promise<boolean> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      void vscode.window.showErrorMessage(t('Open a folder before initializing a repository.'));
      return false;
    }
    const dir = folder.uri.fsPath;
    const check = await this.runner.run({
      args: ['check-ref-format', '--branch', defaultBranch],
      cwd: dir,
    });
    if (check.exitCode !== 0) throw new Error(t('Invalid branch name: {0}', defaultBranch));

    const init = await this.runner.run({ args: ['init', '-q'], cwd: dir });
    if (init.exitCode !== 0) {
      throw new Error(init.stderr.toString('utf8').trim() || 'git init failed');
    }
    const head = await this.runner.run({
      args: ['symbolic-ref', 'HEAD', `refs/heads/${defaultBranch}`],
      cwd: dir,
    });
    if (head.exitCode !== 0) {
      throw new Error(head.stderr.toString('utf8').trim() || 'Cannot set the default branch');
    }
    await this.discover(dir);
    return true;
  }

  /** Clones `url` into `targetDir`; the parent directory must exist. */
  async cloneRepository(url: string, targetDir: string, signal?: AbortSignal): Promise<void> {
    const result = await this.runner.run({
      args: ['clone', '--', url, targetDir],
      cwd: path.dirname(targetDir),
      timeoutMs: 300_000,
      ...(signal ? { signal } : {}),
    });
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.toString('utf8').trim() || `git clone failed (exit ${result.exitCode})`);
    }
  }

  async discover(startPath: string): Promise<void> {    try {
      const resolved = await resolveRepositoryIdentity(this.runner, startPath);
      const kind = await detectRepositoryKind(this.runner, resolved);
      const repoId = makeRepositoryId(resolved.commonGitDir, resolved.gitDir);
      if (this.entries.has(repoId)) return;
      const identity: RepositoryIdentity = { ...resolved, repoId, kind };
      this.entries.set(repoId, { identity, git: new GitRepository(identity, this.runner) });
      this.logger.info(`Registered repository ${repoId} (${kind}) at ${resolved.rootPath}`);
      this._onDidChange.fire();
    } catch (error) {
      this.logger.debug(
        `No Git repository at ${startPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private unregisterRoot(rootPath: string): void {
    for (const [repoId, entry] of this.entries) {
      if (entry.identity.rootPath === rootPath) {
        this.entries.delete(repoId);
        this.logger.info(`Unregistered repository ${repoId}`);
        this._onDidChange.fire();
        return;
      }
    }
  }

  get(repoId: RepositoryId): RegisteredRepository | undefined {
    return this.entries.get(repoId);
  }

  all(): RegisteredRepository[] {
    return [...this.entries.values()];
  }

  first(): RegisteredRepository | undefined {
    return this.entries.values().next().value as RegisteredRepository | undefined;
  }

  /** Finds the repository containing an absolute file path. */
  findForPath(filePath: string): RegisteredRepository | undefined {
    let best: RegisteredRepository | undefined;
    for (const entry of this.entries.values()) {
      if (!isPathInside(entry.identity.rootPath, filePath)) continue;
      if (!best || entry.identity.rootPath.length > best.identity.rootPath.length) best = entry;
    }
    return best;
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
    this._onDidChange.dispose();
  }
}
