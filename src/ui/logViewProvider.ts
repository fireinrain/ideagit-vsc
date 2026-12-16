import * as vscode from 'vscode';
import { t } from '../common/i18n';
import * as path from 'node:path';
import { isPathInside } from '../common/pathSafety';
import {
  PROTOCOL_VERSION,
  parseWebviewMessage,
  type BranchItem,
  type CommitListEntry,
  type HostToWebview,
  type RepoListItem,
} from '../protocol/messages';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { RefreshCoordinator } from '../application/refreshCoordinator';
import type { LogService } from '../application/logService';
import type { CommitActionsService } from '../application/commitActionsService';
import type { Logger } from '../common/logger';
import { EMPTY_TREE_HASH } from '../domain/commit/emptyTree';
import { headLabel } from '../domain/repository/headState';
import { operationLabel } from '../domain/operation/operationState';
import { isRepositoryId, type RepositoryId } from '../domain/repository/repositoryId';
import type { LogFilter } from '../domain/commit/logFilter';
import type { CommitSummary } from '../domain/commit/commit';
import type { RepositorySnapshot } from '../domain/repository/repositorySnapshot';
import { emptyDocumentUri } from './emptyContentProvider';
import { gitBlobUri } from './gitBlobContentProvider';
import { logStrings, renderLogHtml } from './logHtml';
import { issueMessageParts } from '../application/issueLinks';
import type { LayoutStore } from '../persistence/layoutStore';

export interface LogViewDeps {
  registry: RepositoryRegistry;
  refresh: RefreshCoordinator;
  logService: LogService;
  commitActions: CommitActionsService;
  layout: LayoutStore;
  logger: Logger;
}

type HostPayload<T extends HostToWebview['type']> = Extract<HostToWebview, { type: T }>['payload'];

/**
 * Git Log as a WebviewView inside the bottom panel (next to Terminal, Debug
 * Console and Output), not as an editor tab.
 */
export class LogViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'ideagit.log';

  private view: vscode.WebviewView | undefined;
  private ready = false;
  private selectedRepoId: RepositoryId | undefined;
  private requestedRepoId: RepositoryId | undefined;
  private currentFilter: LogFilter = {};
  private lastHeadCommit: string | undefined;
  private requestSeq = 0;
  private busyCount = 0;
  private disposed = false;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly deps: LogViewDeps,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.disposables.push(
      this.deps.refresh.onDidSnapshot((snapshot) => void this.handleSnapshot(snapshot)),
      this.deps.registry.onDidChange(() => void this.sendInit()),
    );
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'media'),
        vscode.Uri.joinPath(this.extensionUri, 'resources'),
      ],
    };
    view.webview.html = renderLogHtml(view.webview, this.extensionUri);
    view.webview.onDidReceiveMessage((raw: unknown) => void this.onMessage(raw), undefined, this.disposables);
    view.onDidDispose(
      () => {
        this.view = undefined;
        this.ready = false;
      },
      undefined,
      this.disposables,
    );
  }

  /** Reveals the panel view and optionally selects a repository. */
  async show(repoId?: RepositoryId): Promise<void> {
    if (repoId) this.requestedRepoId = repoId;
    try {
      await vscode.commands.executeCommand(`${LogViewProvider.viewId}.focus`);
    } catch (error) {
      this.deps.logger.error('Failed to focus the Git Log view', error);
      return;
    }
    if (repoId && this.ready) {
      await this.selectRepository(repoId);
    }
  }

  refresh(): void {
    if (this.ready) void this.queryLog(this.currentFilter);
  }

  /** True when the Log webview is currently visible in the panel. */
  isVisible(): boolean {
    return this.view?.visible ?? false;
  }

  private nextRequestId(): string {
    return `host-${++this.requestSeq}`;
  }

  private send<T extends HostToWebview['type']>(type: T, payload: HostPayload<T>, repoId?: string): void {
    if (this.disposed || !this.view) return;
    void this.view.webview.postMessage({
      v: PROTOCOL_VERSION,
      requestId: this.nextRequestId(),
      type,
      payload,
      repoId,
    });
  }

  private setBusy(busy: boolean, label?: string): void {
    this.busyCount = Math.max(0, this.busyCount + (busy ? 1 : -1));
    if (this.busyCount > 0 && label) this.send('busy', { busy: true, label });
    else if (this.busyCount === 0) this.send('busy', { busy: false });
  }

  private async onMessage(raw: unknown): Promise<void> {
    const message = parseWebviewMessage(raw);
    if (!message) {
      this.deps.logger.warn('Rejected malformed webview message');
      return;
    }
    try {
      switch (message.type) {
        case 'ready':
          this.ready = true;
          if (this.requestedRepoId) {
            this.selectedRepoId = this.requestedRepoId;
            this.requestedRepoId = undefined;
          }
          await this.sendInit();
          await this.queryLog({});
          break;
        case 'repo.select':
          await this.selectRepository(message.payload.repoId as RepositoryId);
          break;
        case 'log.query':
          await this.queryLog(message.payload.filter);
          break;
        case 'log.loadMore':
          await this.loadMore();
          break;
        case 'commit.select':
          await this.selectCommit(message.payload.hash, message.payload.parentHash);
          break;
        case 'commit.action':
          await this.runCommitAction(message.payload.hash, message.payload.action);
          break;
        case 'file.select':
          await this.previewFile(message.payload.hash, message.payload.parentHash, message.payload.path);
          break;
        case 'diff.open':
          await this.openDiff(message.payload.hash, message.payload.parentHash, message.payload.path);
          break;
        case 'file.action':
          await this.runFileAction(message.payload.hash, message.payload.path, message.payload.action);
          break;
        case 'refresh':
          this.refresh();
          break;
        case 'layout.save':
          await this.deps.layout.save('log', message.payload.panes);
          break;
        case 'open.external':
          await vscode.env.openExternal(vscode.Uri.parse(message.payload.url));
          break;
      }
    } catch (error) {
      this.deps.logger.error('Webview request failed', error);
      this.send('error', { message: error instanceof Error ? error.message : String(error) });
    }
  }

  private resolveRepoId(candidate?: string): RepositoryId | undefined {
    if (!candidate) return this.selectedRepoId ?? this.deps.registry.first()?.identity.repoId;
    if (!isRepositoryId(candidate)) return undefined;
    return this.deps.registry.get(candidate)?.identity.repoId;
  }

  private async selectRepository(repoId: RepositoryId): Promise<void> {
    const resolved = this.resolveRepoId(repoId);
    if (!resolved) {
      this.send('error', { message: t('Unknown repository.') });
      return;
    }
    this.selectedRepoId = resolved;
    this.currentFilter = {};
    await this.sendInit();
    await this.queryLog({});
  }

  private async sendInit(): Promise<void> {
    if (!this.ready) return;
    const selectedId = this.selectedRepoId ?? this.deps.registry.first()?.identity.repoId;
    if (selectedId && !this.deps.refresh.getSnapshot(selectedId)) {
      await this.deps.refresh.refresh(selectedId);
    }
    const repos: RepoListItem[] = this.deps.registry.all().map((entry) => {
      const snapshot = this.deps.refresh.getSnapshot(entry.identity.repoId);
      return {
        repoId: entry.identity.repoId,
        label: path.basename(entry.identity.rootPath) || entry.identity.rootPath,
        rootPath: entry.identity.rootPath,
        headLabel: snapshot && snapshot.head.kind !== 'unknown' ? headLabel(snapshot.head) : 'HEAD unknown',
      };
    });
    const branches = collectBranches(selectedId ? this.deps.refresh.getSnapshot(selectedId) : undefined);
    const payload: HostPayload<'init'> = { repos, branches, strings: logStrings() };
    if (this.selectedRepoId) payload.selectedRepoId = this.selectedRepoId;
    const layout = this.deps.layout.get('log');
    if (layout) payload.layout = layout;
    this.send('init', payload, this.selectedRepoId);
  }

  private async queryLog(filter: LogFilter): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) {
      this.send('error', { message: t('No Git repository available. Open a folder containing a Git repository.') });
      return;
    }
    this.selectedRepoId = repoId;
    this.currentFilter = filter;
    this.setBusy(true, t('Loading commits…'));
    try {
      const result = await this.deps.logService.query(repoId, filter);
      if (!result) return;
      const commits: CommitListEntry[] = result.commits.map((commit, index) => ({
        ...toListEntry(commit),
        dag: result.dagRows[index] ?? { nodeLane: 0, laneCount: 1, incoming: [], outgoing: [], joins: [], edges: [] },
      }));
      this.send(
        'log.page',
        {
          commits,
          offset: result.offset,
          hasMore: result.hasMore,
          generation: result.generation,
          filter: result.filter,
          reset: result.reset,
        },
        repoId,
      );
      if (result.reset && commits[0]) {
        await this.selectCommit(commits[0].hash);
      }
    } finally {
      this.setBusy(false);
    }
  }

  private async loadMore(): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    this.setBusy(true, t('Loading more commits…'));
    try {
      const result = await this.deps.logService.loadMore(repoId);
      if (!result) return;
      const commits: CommitListEntry[] = result.commits.map((commit, index) => ({
        ...toListEntry(commit),
        dag: result.dagRows[index] ?? { nodeLane: 0, laneCount: 1, incoming: [], outgoing: [], joins: [], edges: [] },
      }));
      this.send(
        'log.page',
        {
          commits,
          offset: result.offset,
          hasMore: result.hasMore,
          generation: result.generation,
          filter: result.filter,
          reset: false,
        },
        repoId,
      );
    } finally {
      this.setBusy(false);
    }
  }

  private async selectCommit(hash: string, parentHash?: string): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    this.setBusy(true, t('Loading commit…'));
    try {
      const selection = await this.deps.logService.selectCommit(repoId, hash, parentHash);
      if (!selection) return;
      const details = selection.details;
      this.send(
        'commit.details',
        {
          hash: details.hash,
          message: details.message,
          messageParts: issueMessageParts(details.message),
          authorName: details.authorName,
          authorDate: details.authorDate,
          parents: details.parents,
          parentHash: selection.parentHash,
          refs: details.refs,
          files: details.files.map((file) => {
            const entry: { path: string; status: string; originalPath?: string } = {
              path: file.path,
              status: file.status,
            };
            if (file.originalPath) entry.originalPath = file.originalPath;
            return entry;
          }),
          ...(details.authorEmail ? { authorEmail: details.authorEmail } : {}),
          ...(details.commitDate ? { commitDate: details.commitDate } : {}),
        },
        repoId,
      );
      const firstFile = details.files[0];
      if (firstFile) await this.previewFile(hash, selection.parentHash, firstFile.path);
    } finally {
      this.setBusy(false);
    }
  }

  private async runCommitAction(hash: string, action: import('../protocol/messages').CommitAction): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    if (action === 'interactiveRebase') {
      await vscode.commands.executeCommand('ideagit.interactiveRebase', repoId, hash);
      return;
    }
    if (action === 'compareWithLocal') {
      await this.compareWithLocal(hash);
      return;
    }
    if (action === 'openRemoteCommit') {
      await vscode.commands.executeCommand('ideagit.openCommitPage', repoId, hash);
      return;
    }
    const label =
      action === 'checkout'
        ? t('Checking out…')
        : action === 'createBranch'
          ? t('Creating branch…')
          : t('Copying…');
    this.setBusy(true, label);
    let changed = false;
    try {
      changed = await this.deps.commitActions.run(repoId, hash, action);
    } finally {
      this.setBusy(false);
    }
    if (changed) {
      await this.deps.refresh.refresh(repoId);
      await this.sendInit();
      await this.queryLog(this.currentFilter);
    }
  }

  private async runFileAction(
    hash: string,
    filePath: string,
    action: 'open' | 'openAtRevision' | 'history' | 'copyPath' | 'openRemote',
  ): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    const entry = this.deps.registry.get(repoId);
    if (!entry) return;
    const absolute = path.resolve(entry.identity.rootPath, filePath);
    if (!isPathInside(entry.identity.rootPath, absolute)) {
      void vscode.window.showErrorMessage(t('File is outside the repository.'));
      return;
    }
    const uri = vscode.Uri.file(absolute);
    switch (action) {
      case 'open':
        try {
          await vscode.window.showTextDocument(uri, { preview: true });
        } catch {
          void vscode.window.showErrorMessage(t('Cannot open file: {0}', filePath));
        }
        return;
      case 'openAtRevision': {
        const selection = await this.deps.logService.selectCommit(repoId, hash);
        if (!selection) return;
        const changed = selection.details.files.find(
          (file) => file.path === filePath || file.originalPath === filePath,
        );
        if (!changed) {
          void vscode.window.showErrorMessage(t('File is not part of the selected commit.'));
          return;
        }
        const deleted = changed.status === 'D';
        const ref = deleted ? selection.parentHash : hash;
        const pathAtRef = deleted ? (changed.originalPath ?? changed.path) : changed.path;
        const revisionUri = gitBlobUri(vscode.Uri.file(entry.identity.rootPath), repoId, ref, pathAtRef);
        try {
          await vscode.window.showTextDocument(revisionUri, { preview: true });
        } catch {
          void vscode.window.showErrorMessage(t('Cannot open file at revision: {0}', filePath));
        }
        return;
      }
      case 'history':
        await vscode.commands.executeCommand('ideagit.fileHistory', uri);
        return;      case 'copyPath':
        await vscode.env.clipboard.writeText(absolute);
        vscode.window.setStatusBarMessage(t('Path copied'), 2000);
        return;
      case 'openRemote':
        await vscode.commands.executeCommand('ideagit.openFilePage', repoId, hash, filePath);
        return;
    }
  }

  private async compareWithLocal(hash: string): Promise<void> {    const repoId = this.resolveRepoId();
    if (!repoId) return;
    const entry = this.deps.registry.get(repoId);
    if (!entry) return;

    const selection = await this.deps.logService.selectCommit(repoId, hash);
    if (!selection) return;
    const files = selection.details.files;
    if (files.length === 0) {
      void vscode.window.showInformationMessage(t('This commit has no changed files.'));
      return;
    }
    const picked = await vscode.window.showQuickPick(
      files.map((file) => ({ label: file.path, description: file.status, file })),
      { placeHolder: t('Compare {0} with working tree', hash.slice(0, 8)) },
    );
    if (!picked) return;

    const rootUri = vscode.Uri.file(entry.identity.rootPath);
    // A file deleted by the commit only exists on the parent side.
    const leftRef = picked.file.status === 'D' ? selection.parentHash : hash;
    const leftUri = gitBlobUri(rootUri, repoId, leftRef, picked.file.path);
    const rightUri = vscode.Uri.joinPath(rootUri, picked.file.path);
    const rightExists = await vscode.workspace.fs.stat(rightUri).then(
      () => true,
      () => false,
    );
    await vscode.commands.executeCommand(
      'vscode.diff',
      leftUri,
      rightExists ? rightUri : emptyDocumentUri(),
      `${picked.file.path} (${hash.slice(0, 8)} ↔ working tree)`,
      { preview: true },
    );
  }

  private async previewFile(hash: string, parentHash: string, filePath: string): Promise<void> {    const repoId = this.resolveRepoId();
    if (!repoId) return;
    this.setBusy(true, t('Loading diff…'));
    try {
      const preview = await this.deps.logService.getDiff(repoId, hash, parentHash, filePath);
      if (!preview) {
        this.send('error', { message: t('File is not part of the selected commit.') }, repoId);
        return;
      }
      this.send(
        'diff.preview',
        {
          hash,
          parentHash: preview.parentHash,
          path: preview.path,
          patch: preview.patch,
          binary: preview.binary,
          truncated: preview.truncated,
        },
        repoId,
      );
    } finally {
      this.setBusy(false);
    }
  }

  private async openDiff(hash: string, parentHash: string, filePath: string): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    const entry = this.deps.registry.get(repoId);
    if (!entry) return;
    const resolved = await this.deps.logService.resolveFile(repoId, hash, parentHash, filePath);
    if (!resolved) {
      this.send('error', { message: t('File is not part of the selected commit.') }, repoId);
      return;
    }
    const rootUri = vscode.Uri.file(entry.git.rootPath);
    const leftUri =
      resolved.parentHash === EMPTY_TREE_HASH
        ? emptyDocumentUri()
        : gitBlobUri(rootUri, repoId, resolved.parentHash, resolved.oldPath);
    const rightUri = gitBlobUri(rootUri, repoId, hash, resolved.newPath);
    await vscode.commands.executeCommand(
      'vscode.diff',
      leftUri,
      rightUri,
      `${resolved.newPath} (${resolved.parentHash.slice(0, 8)} ↔ ${hash.slice(0, 8)})`,
      { preview: true },
    );
  }

  private async handleSnapshot(snapshot: RepositorySnapshot): Promise<void> {
    if (snapshot.repoId !== this.selectedRepoId) return;
    this.send(
      'repo.snapshot',
      {
        headLabel: snapshot.head.kind === 'unknown' ? 'HEAD unknown' : headLabel(snapshot.head),
        operationLabel: operationLabel(snapshot.operation),
        changes: snapshot.changes,
      },
      snapshot.repoId,
    );
    const commit =
      snapshot.head.kind === 'attached' || snapshot.head.kind === 'detached' ? snapshot.head.commit : undefined;
    const previous = this.lastHeadCommit;
    this.lastHeadCommit = commit;
    const autoRefresh = vscode.workspace.getConfiguration('ideagit').get<boolean>('log.autoRefresh', true);
    if (previous !== undefined && commit !== previous && autoRefresh && this.busyCount === 0 && this.ready) {
      await this.sendInit();
      await this.queryLog(this.currentFilter);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const disposable of this.disposables) disposable.dispose();
  }
}

function collectBranches(snapshot: RepositorySnapshot | undefined): BranchItem[] {
  if (!snapshot) return [];
  const current = snapshot.head.kind === 'attached' ? snapshot.head.branchName : undefined;
  return snapshot.refs
    .filter((ref) => ref.kind === 'branch' || ref.kind === 'remote' || ref.kind === 'tag')
    .map((ref) => ({
      name: ref.shortName,
      kind: ref.kind === 'remote' ? 'remote' : ref.kind === 'tag' ? 'tag' : 'branch',
      current: ref.kind === 'branch' && ref.shortName === current,
    }));
}

function toListEntry(commit: CommitSummary): Omit<CommitListEntry, 'dag'> {
  return {
    hash: commit.hash,
    shortHash: commit.shortHash,
    subject: commit.subject,
    authorName: commit.authorName,
    authorDate: commit.authorDate,
    refs: commit.refs.map((ref) => ({ name: ref.name, kind: ref.kind })),
    parents: commit.parents,
  };
}
