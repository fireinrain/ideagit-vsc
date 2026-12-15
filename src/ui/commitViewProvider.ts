import * as vscode from 'vscode';
import * as path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import {
  PROTOCOL_VERSION,
  parseCommitWebviewMessage,
  type CommitFileItem,
  type CommitHostToWebview,
  type RepoListItem,
} from '../protocol/messages';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { ChangesService, DiffParticipant } from '../application/changesService';
import type { RefreshCoordinator } from '../application/refreshCoordinator';
import type { Logger } from '../common/logger';
import type { RepositoryId } from '../domain/repository/repositoryId';
import { isRepositoryId } from '../domain/repository/repositoryId';
import type { RepositorySnapshot } from '../domain/repository/repositorySnapshot';
import { headLabel } from '../domain/repository/headState';
import type { ChangeGroupId, GroupedChange } from '../domain/status/changeGroups';
import { emptyDocumentUri } from './emptyContentProvider';
import { gitBlobUri } from './gitBlobContentProvider';
import type { CommitChecksService } from '../application/commitCheckRegistry';
import type { LayoutStore } from '../persistence/layoutStore';
import type { ChangelistService } from '../application/changelistService';
import type { CommitMessageStore } from '../persistence/commitMessageStore';
import { nextConflictIndex } from '../domain/operation/conflictNavigation';
import { listIdForPath, stagedPathsOutsideChangelist, type RepositoryChangelists } from '../domain/changelist/changelistState';

export interface CommitViewDeps {
  registry: RepositoryRegistry;
  changes: ChangesService;
  refresh: RefreshCoordinator;
  commitChecks: CommitChecksService;
  layout: LayoutStore;
  changelists: ChangelistService;
  messageStore: CommitMessageStore;
  logger: Logger;
}

type HostPayload<T extends CommitHostToWebview['type']> = Extract<CommitHostToWebview, { type: T }>['payload'];

/**
 * Read-only Commit workbench view (Phase 2, first slice): staged/unstaged/
 * untracked/conflicted groups and per-file diff. Stage/Unstage come next.
 */
export class CommitViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'ideagit.commit';

  private view: vscode.WebviewView | undefined;
  private ready = false;
  private selectedRepoId: RepositoryId | undefined;
  private requestedRepoId: RepositoryId | undefined;
  private selectedFile: { path: string; group: ChangeGroupId } | undefined;
  private requestSeq = 0;
  private busyCount = 0;
  private disposed = false;
  private readonly conflictCursor = new Map<RepositoryId, number>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly deps: CommitViewDeps,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.disposables.push(
      this.deps.refresh.onDidSnapshot((snapshot) => void this.onSnapshot(snapshot)),
      this.deps.registry.onDidChange(() => void this.sendInit()),
      this.deps.changelists.onDidChange(() => {
        void this.sendInit();
        void this.sendChanges();
      }),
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
    view.webview.html = renderHtml(view.webview, this.extensionUri);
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

  async show(repoId?: RepositoryId): Promise<void> {
    if (repoId) this.requestedRepoId = repoId;
    try {
      await vscode.commands.executeCommand(`${CommitViewProvider.viewId}.focus`);
    } catch (error) {
      this.deps.logger.error('Failed to focus the Commit view', error);
      return;
    }
    if (repoId && this.ready) await this.selectRepository(repoId);
  }

  refresh(): void {
    if (this.ready) void this.sendChanges();
  }

  private nextRequestId(): string {
    return `commit-${++this.requestSeq}`;
  }

  private send<T extends CommitHostToWebview['type']>(type: T, payload: HostPayload<T>, repoId?: string): void {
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
    const message = parseCommitWebviewMessage(raw);
    if (!message) {
      this.deps.logger.warn('Rejected malformed commit webview message');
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
          await this.sendChanges();
          break;
        case 'repo.select':
          await this.selectRepository(message.payload.repoId as RepositoryId);
          break;
        case 'file.select':
          await this.preview(message.payload.path, message.payload.group);
          break;
        case 'diff.open':
          await this.openDiff(message.payload.path, message.payload.group);
          break;
        case 'file.stage':
          await this.applyFileAction(message.payload.path, message.payload.group, 'stage');
          break;
        case 'file.unstage':
          await this.applyFileAction(message.payload.path, message.payload.group, 'unstage');
          break;
        case 'file.discard':
          await this.discardFile(message.payload.path, message.payload.group);
          break;
        case 'hunk.apply':
          await this.applyHunk(message.payload.path, message.payload.group, message.payload.hunkIndex);
          break;
        case 'hunk.applyLines':
          await this.applyHunkLines(
            message.payload.path,
            message.payload.group,
            message.payload.hunkIndex,
            message.payload.lines,
          );
          break;
        case 'file.merge':
          await this.openMergeEditor(message.payload.path, message.payload.group);
          break;
        case 'file.resolve':
          await this.markResolved(message.payload.path, message.payload.group);
          break;
        case 'file.takeSide':
          await this.takeConflictSide(message.payload.path, message.payload.group, message.payload.side);
          break;
        case 'commit.execute':
          await this.commit(message.payload.message, {
            amend: message.payload.amend === true,
            signoff: message.payload.signoff === true,
            sign: message.payload.sign === true,
            push: message.payload.push === true,
            ...(message.payload.author ? { author: message.payload.author } : {}),
            ...(message.payload.changelistId ? { changelistId: message.payload.changelistId } : {}),
          });
          break;
        case 'amend.prepare':
          await this.sendAmendMessage();
          break;
        case 'commit.history':
          await this.showMessageHistory();
          break;
        case 'commit.template':
          await this.sendCommitTemplate();
          break;
        case 'refresh':
          await this.sendChanges();
          break;
        case 'layout.save':
          await this.deps.layout.save('commit', message.payload.panes);
          break;
      }
    } catch (error) {
      this.deps.logger.error('Commit webview request failed', error);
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
      this.send('error', { message: 'Unknown repository.' });
      return;
    }
    this.selectedRepoId = resolved;
    this.selectedFile = undefined;
    await this.sendInit();
    await this.sendChanges();
  }

  private async sendInit(): Promise<void> {
    if (!this.ready) return;
    const repos: RepoListItem[] = this.deps.registry.all().map((entry) => {
      const snapshot = this.deps.refresh.getSnapshot(entry.identity.repoId);
      return {
        repoId: entry.identity.repoId,
        label: path.basename(entry.identity.rootPath) || entry.identity.rootPath,
        rootPath: entry.identity.rootPath,
        headLabel: snapshot && snapshot.head.kind !== 'unknown' ? headLabel(snapshot.head) : '',
      };
    });
    const payload: HostPayload<'init'> = { repos };
    if (this.selectedRepoId) {
      payload.selectedRepoId = this.selectedRepoId;
      const state = this.deps.changelists.get(this.selectedRepoId);
      payload.changelists = state.lists.map((list) => ({
        id: list.id,
        name: list.name,
        isDefault: list.isDefault,
      }));
    }
    const layout = this.deps.layout.get('commit');
    if (layout) payload.layout = layout;
    this.send('init', payload, this.selectedRepoId);
  }

  private async sendChanges(): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) {
      this.send('error', { message: 'No Git repository available.' });
      return;
    }
    this.selectedRepoId = repoId;
    this.setBusy(true, 'Loading changes…');
    try {
      const snapshot = await this.deps.changes.getChanges(repoId);
      if (!snapshot) return;
      const changelistState = this.deps.changelists.get(repoId);
      const payload: HostPayload<'changes'> = {
        headLabel: snapshot.headLabel,
        operationLabel: snapshot.operationLabel,
        staged: toItems(snapshot.groups.staged, changelistState),
        unstaged: toItems(snapshot.groups.unstaged, changelistState),
        untracked: toItems(snapshot.groups.untracked, changelistState),
        conflicted: toItems(snapshot.groups.conflicted, changelistState),
      };
      this.send('changes', payload, repoId);

      const all = [
        ...snapshot.groups.conflicted,
        ...snapshot.groups.staged,
        ...snapshot.groups.unstaged,
        ...snapshot.groups.untracked,
      ];
      // Keep the selection on the same file even when it moves between
      // groups (e.g. unstaged -> staged).
      const match = this.selectedFile ? all.find((item) => item.path === this.selectedFile?.path) : undefined;
      this.selectedFile = match ? { path: match.path, group: match.group } : undefined;
      const target = this.selectedFile ?? (all[0] ? { path: all[0].path, group: all[0].group } : undefined);
      if (target) {
        this.selectedFile = { path: target.path, group: target.group };
        await this.preview(target.path, target.group);
      }
    } finally {
      this.setBusy(false);
    }
  }

  private async preview(filePath: string, group: ChangeGroupId): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    this.setBusy(true, 'Loading diff…');
    try {
      const diff = await this.deps.changes.getDiff(repoId, filePath, group);
      if (!diff) return;
      this.selectedFile = { path: diff.path, group };
      this.send(
        'diff.preview',
        {
          path: diff.path,
          group,
          patch: diff.patch,
          binary: diff.binary,
          truncated: diff.truncated,
        },
        repoId,
      );
    } finally {
      this.setBusy(false);
    }
  }

  private async applyFileAction(filePath: string, group: ChangeGroupId, action: 'stage' | 'unstage'): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    this.setBusy(true, action === 'stage' ? 'Staging file…' : 'Unstaging file…');
    try {
      const changed =
        action === 'stage'
          ? await this.deps.changes.stageFile(repoId, filePath, group)
          : await this.deps.changes.unstageFile(repoId, filePath, group);
      if (changed) {
        await this.deps.refresh.refresh(repoId);
        await this.sendChanges();
      }
    } finally {
      this.setBusy(false);
    }
  }

  private async commit(
    message: string,
    options: { amend: boolean; signoff: boolean; sign: boolean; author?: string; push: boolean; changelistId?: string },
  ): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    if (options.amend) {
      const answer = await vscode.window.showWarningMessage(
        "Amend the last commit? Its hash will change; already pushed history would need a force push.",
        { modal: true },
        'Amend',
      );
      if (answer !== 'Amend') {
        this.send('commit.result', { success: false, error: 'Amend cancelled.' }, repoId);
        return;
      }
    }
    this.setBusy(true, options.amend ? 'Amending…' : 'Committing…');
    let committed = false;
    try {
      const snapshot = await this.deps.changes.getChanges(repoId);
      if (!snapshot) return;

      // Changelist scope is enforced here, on the real index: if staged files
      // outside the selected changelist exist, the commit is blocked instead of
      // pretending only the selected changelist is committed.
      if (options.changelistId) {
        const changelistState = this.deps.changelists.get(repoId);
        const list = changelistState.lists.find((entry) => entry.id === options.changelistId);
        const outside = stagedPathsOutsideChangelist(
          changelistState,
          snapshot.groups.staged.map((item) => item.path),
          options.changelistId,
        );
        if (outside.length > 0) {
          const preview = outside.slice(0, 5).join(', ') + (outside.length > 5 ? ', …' : '');
          const reason = `${outside.length} staged file(s) are outside '${list?.name ?? options.changelistId}': ${preview}. Unstage them first or choose All changelists.`;
          this.send('commit.result', { success: false, error: reason }, repoId);
          void vscode.window.showErrorMessage(reason);
          return;
        }
      }

      const checks = await this.deps.commitChecks.run({
        repoId,
        message,
        groups: snapshot.groups,
        amend: options.amend,
      });
      const failures = checks.filter((check) => check.severity === 'failure');
      if (failures.length > 0) {
        const summary = failures.map((failure) => failure.title).join('; ');
        this.send('commit.result', { success: false, error: `Commit checks failed: ${summary}` }, repoId);
        void vscode.window.showErrorMessage(`Commit blocked by checks: ${summary}`);
        return;
      }
      const warnings = checks.filter((check) => check.severity === 'warning');
      if (warnings.length > 0) {
        const answer = await vscode.window.showWarningMessage(
          `Commit checks reported warnings: ${warnings.map((warning) => warning.title).join('; ')}`,
          { modal: true },
          'Commit Anyway',
        );
        if (answer !== 'Commit Anyway') {
          this.send('commit.result', { success: false, error: 'Commit cancelled by checks.' }, repoId);
          return;
        }
      }

      const result = await this.deps.changes.commit(repoId, message, {
        amend: options.amend,
        signoff: options.signoff,
        sign: options.sign,
        ...(options.author ? { author: options.author } : {}),
      });
      this.send('commit.result', result.ok ? { success: true } : { success: false, error: result.error }, repoId);
      if (!result.ok) {
        void vscode.window.showErrorMessage(`Commit failed: ${result.error}`);
        return;
      }
      committed = true;
      await this.deps.messageStore.add(message);
      await this.deps.refresh.refresh(repoId);
      await this.sendChanges();
    } finally {
      this.setBusy(false);
    }
    if (committed && options.push) {
      await vscode.commands.executeCommand('ideagit.push', repoId);
    }
  }

  private async showMessageHistory(): Promise<void> {
    const history = this.deps.messageStore.list();
    if (history.length === 0) {
      void vscode.window.showInformationMessage('No recent commit messages.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      history.map((message) => ({
        label: message.split('\n')[0] ?? '',
        description: message.includes('\n') ? 'multi-line' : undefined,
        message,
      })),
      { placeHolder: 'Recent commit messages', matchOnDescription: true },
    );
    if (!picked) return;
    this.send('commit.message', { message: picked.message, source: 'history' }, this.selectedRepoId);
  }

  private async sendCommitTemplate(): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    const entry = this.deps.registry.get(repoId);
    if (!entry) return;
    try {
      const configured = await entry.git.getConfig('commit.template');
      if (!configured) return;
      const resolved = path.isAbsolute(configured)
        ? configured
        : path.resolve(entry.identity.rootPath, configured);
      const content = await fs.readFile(resolved, 'utf8');
      this.send('commit.message', { message: content.slice(0, 100_000), source: 'template' }, repoId);
    } catch (error) {
      this.deps.logger.warn(
        `Cannot read commit.template: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async sendAmendMessage(): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    const entry = this.deps.registry.get(repoId);
    if (!entry) return;
    const head = await entry.git.headCommit();
    if (!head) {
      this.send('error', { message: 'Nothing to amend: the repository has no commits.' }, repoId);
      return;
    }
    const commit = await entry.git.showCommit(head);
    this.send('amend.message', { message: commit?.message ?? '' }, repoId);
  }

  private async discardFile(filePath: string, group: ChangeGroupId): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    const label =
      group === 'untracked'
        ? `Delete untracked file '${filePath}'? This cannot be undone.`
        : group === 'staged'
          ? `Discard all changes (staged and unstaged) in '${filePath}'? This cannot be undone.`
          : `Discard working tree changes in '${filePath}'? This cannot be undone.`;
    const answer = await vscode.window.showWarningMessage(label, { modal: true }, 'Discard');
    if (answer !== 'Discard') return;

    this.setBusy(true, 'Discarding changes…');
    try {
      const changed = await this.deps.changes.discardFile(repoId, filePath, group);
      if (!changed) return;
      await this.deps.refresh.refresh(repoId);
      await this.sendChanges();
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      this.setBusy(false);
    }
  }

  private async applyHunk(filePath: string, group: ChangeGroupId, hunkIndex: number): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    this.setBusy(true, group === 'staged' ? 'Unstaging hunk…' : 'Staging hunk…');
    try {
      const changed = await this.deps.changes.applyHunk(repoId, filePath, group, hunkIndex);
      if (!changed) return;
      await this.deps.refresh.refresh(repoId);
      await this.sendChanges();
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      this.setBusy(false);
    }
  }

  private async takeConflictSide(
    filePath: string,
    group: ChangeGroupId,
    requestedSide: 'ours' | 'theirs' | 'ask',
  ): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    if (group !== 'conflicted') {
      this.send('error', { message: 'Only conflicted files can be resolved this way.' }, repoId);
      return;
    }

    let side: 'ours' | 'theirs' = requestedSide === 'theirs' ? 'theirs' : 'ours';
    if (requestedSide === 'ask') {
      const picked = await vscode.window.showQuickPick(
        [
          { label: 'Take current (stage 2 / ours)', value: 'ours' as const },
          { label: 'Take incoming (stage 3 / theirs)', value: 'theirs' as const },
        ],
        { placeHolder: `Resolve '${filePath}' by taking one side` },
      );
      if (!picked) return;
      side = picked.value;
    }

    const entry = this.deps.registry.get(repoId);
    const operation = entry ? await entry.git.operationState() : { kind: 'idle' as const };
    const context =
      operation.kind === 'rebase'
        ? side === 'ours'
          ? 'the branch being rebased onto'
          : 'the commit being replayed'
        : side === 'ours'
          ? 'the current branch'
          : 'the incoming branch';
    const stage = side === 'ours' ? 2 : 3;
    const answer = await vscode.window.showWarningMessage(
      `Take stage ${stage} (${side}) - ${context} - for '${filePath}'? The other side and the conflict markers are discarded.`,
      { modal: true },
      'Take Side',
    );
    if (answer !== 'Take Side') return;

    this.setBusy(true, 'Resolving conflict…');
    try {
      const resolved = await this.deps.changes.takeConflictSide(repoId, filePath, side);
      if (!resolved) return;
      await this.deps.refresh.refresh(repoId);
      await this.sendChanges();
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      this.setBusy(false);
    }
  }

  private async applyHunkLines(
    filePath: string,
    group: ChangeGroupId,
    hunkIndex: number,
    lines: number[],
  ): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    this.setBusy(true, group === 'staged' ? 'Unstaging lines…' : 'Staging lines…');
    try {
      const changed = await this.deps.changes.applyHunkLines(repoId, filePath, group, hunkIndex, lines);
      if (!changed) return;
      await this.deps.refresh.refresh(repoId);
      await this.sendChanges();
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      this.setBusy(false);
    }
  }

  private async markResolved(filePath: string, group: ChangeGroupId): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    if (group !== 'conflicted') {
      this.send('error', { message: 'Only conflicted files can be marked resolved.' }, repoId);
      return;
    }
    this.setBusy(true, 'Marking resolved…');
    try {
      const resolved = await this.deps.changes.markResolved(repoId, filePath);
      if (!resolved) return;
      await this.deps.refresh.refresh(repoId);
      await this.sendChanges();
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      this.setBusy(false);
    }
  }

  /** Cycles through conflicted files and opens each in the merge editor. */
  async navigateConflict(direction: 1 | -1): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    const snapshot = await this.deps.changes.getChanges(repoId);
    const conflicts = snapshot?.groups.conflicted ?? [];
    if (conflicts.length === 0) {
      void vscode.window.showInformationMessage('No merge conflicts in this repository.');
      return;
    }
    const index = nextConflictIndex(this.conflictCursor.get(repoId) ?? -1, conflicts.length, direction);
    this.conflictCursor.set(repoId, index);
    const item = conflicts[index];
    if (!item) return;
    vscode.window.setStatusBarMessage(`Conflict ${index + 1}/${conflicts.length}: ${item.path}`, 5000);
    await this.openMergeEditor(item.path, 'conflicted');
  }

  /** Opens a conflict in the merge editor for a specific repository. */
  async openConflict(repoId: RepositoryId, filePath: string): Promise<void> {
    if (!this.deps.registry.get(repoId)) return;
    this.selectedRepoId = repoId;
    await this.openMergeEditor(filePath, 'conflicted');
  }

  private async openMergeEditor(filePath: string, group: ChangeGroupId): Promise<void> {
    const repoId = this.resolveRepoId();
    if (!repoId) return;
    const entry = this.deps.registry.get(repoId);
    if (!entry) return;
    if (group !== 'conflicted') {
      this.send('error', { message: 'Only conflicted files can be opened in the merge editor.' }, repoId);
      return;
    }
    const stages = await this.deps.changes.getConflictStages(repoId, filePath);
    if (!stages) {
      this.send('error', { message: 'File is not a conflicted change.' }, repoId);
      return;
    }
    const rootUri = vscode.Uri.file(entry.identity.rootPath);
    const baseUri = stages.base ? gitBlobUri(rootUri, repoId, 'BASE', stages.path) : emptyDocumentUri();
    const oursUri = stages.ours ? gitBlobUri(rootUri, repoId, 'OURS', stages.path) : emptyDocumentUri();
    const theirsUri = stages.theirs ? gitBlobUri(rootUri, repoId, 'THEIRS', stages.path) : emptyDocumentUri();
    const outputUri = vscode.Uri.joinPath(rootUri, stages.path);
    try {
      // Internal workbench command; verified against VS Code 1.149.0.
      await vscode.commands.executeCommand('_open.mergeEditor', {
        base: baseUri,
        input1: { uri: oursUri, title: 'Current (ours)' },
        input2: { uri: theirsUri, title: 'Incoming (theirs)' },
        output: outputUri,
      });
    } catch (error) {
      this.deps.logger.error('Failed to open the merge editor', error);
      void vscode.window.showErrorMessage(
        'Could not open the VS Code merge editor. Open the conflicted file manually and resolve it.',
      );
    }
  }

  private async openDiff(filePath: string, group: ChangeGroupId): Promise<void> {    const repoId = this.resolveRepoId();
    if (!repoId) return;
    const sides = await this.deps.changes.resolveDiff(repoId, filePath, group);
    if (!sides) {
      this.send('error', { message: 'File is not part of the selected change group.' }, repoId);
      return;
    }
    await vscode.commands.executeCommand(
      'vscode.diff',
      this.toUri(repoId, sides.left),
      this.toUri(repoId, sides.right),
      sides.title,
      { preview: true },
    );
  }

  private toUri(repoId: RepositoryId, participant: DiffParticipant): vscode.Uri {
    if (participant.kind === 'empty') return emptyDocumentUri();
    const entry = this.deps.registry.get(repoId);
    if (!entry) return emptyDocumentUri();
    const rootUri = vscode.Uri.file(entry.identity.rootPath);
    if (participant.kind === 'working') return vscode.Uri.joinPath(rootUri, participant.path);
    return gitBlobUri(rootUri, repoId, participant.source, participant.path);
  }

  private async onSnapshot(snapshot: RepositorySnapshot): Promise<void> {
    if (snapshot.repoId !== this.selectedRepoId || !this.ready) return;
    await this.sendChanges();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const disposable of this.disposables) disposable.dispose();
  }
}

function toItems(items: readonly GroupedChange[], state: RepositoryChangelists): CommitFileItem[] {
  return items.map((item) => {
    const entry: CommitFileItem = {
      path: item.path,
      status: item.status,
      changelistId: listIdForPath(state, item.path),
    };
    if (item.originalPath) entry.originalPath = item.originalPath;
    return entry;
  });
}

function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = randomBytes(16).toString('base64');
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'commit.css'));
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'commit.js'));
  const iconBaseUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'icons'));
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${styleUri}">
  <title>Commit</title>
</head>
<body data-icon-base="${iconBaseUri}">
  <div class="app" id="app">
    <header class="toolbar">
      <select id="repo-select" aria-label="Repository"></select>
      <select id="changelist-select" aria-label="Changelist filter"><option value="">All changelists</option></select>
      <span id="head-label" class="branch-chip"></span>
      <span id="operation-label" class="operation-chip" hidden></span>
      <span class="spacer"></span>
      <button id="refresh" class="icon-button" data-icon-name="refresh" title="Refresh" aria-label="Refresh"></button>
    </header>
    <main class="body">
      <section class="changes-pane">
        <div id="changes" class="changes"></div>
      </section>
      <div id="splitter-horizontal" class="splitter splitter-horizontal" role="separator" aria-orientation="horizontal" aria-label="Resize changes pane" tabindex="0"></div>
      <section class="diff-pane">
        <div class="pane-title">
          <span class="pane-title-label" data-icon-name="diff"><span id="diff-title">Diff</span></span>
          <button id="open-diff" class="secondary" type="button" disabled>Open Diff</button>
        </div>
        <div id="diff-preview" class="diff-preview"></div>
      </section>
    </main>
    <div class="commit-box">
      <div class="commit-message-row">
        <textarea id="commit-message" placeholder="Commit message" rows="3" aria-label="Commit message"></textarea>
        <button id="commit-history" class="icon-button" data-icon-name="history" title="Recent commit messages" aria-label="Recent commit messages"></button>
      </div>
      <input id="author-override" type="text" placeholder="Author override (Name &lt;email&gt;)" aria-label="Author override">
      <div class="commit-actions">
        <label class="amend-label"><input id="amend-checkbox" type="checkbox"> Amend</label>
        <label class="amend-label"><input id="signoff-checkbox" type="checkbox"> Sign-off</label>
        <label class="amend-label"><input id="sign-checkbox" type="checkbox"> Sign</label>
        <span id="staged-count" class="staged-count">Nothing staged</span>
        <button id="commit-button" type="button" disabled><span id="commit-button-label">Commit</span></button>
        <button id="commit-push-button" type="button" class="secondary" disabled>Commit and Push</button>
      </div>
    </div>
    <footer id="status" class="status" aria-live="polite"></footer>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
