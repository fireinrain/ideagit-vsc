import * as vscode from 'vscode';
import * as path from 'node:path';
import { Logger } from './common/logger';
import { t } from './common/i18n';
import { GitRunner } from './git/gitRunner';
import { RepositoryRegistry } from './application/repositoryRegistry';
import { RefreshCoordinator } from './application/refreshCoordinator';
import { LogService } from './application/logService';
import { CommitActionsService } from './application/commitActionsService';
import { StatusBarController } from './ui/statusBar';
import { RepositoriesTreeProvider } from './ui/repositoriesTree';
import { StashTreeProvider, type StashFileNode, type StashNode } from './ui/stashTree';
import { StashService } from './application/stashService';
import { WorktreeTreeProvider, type WorktreeNode } from './ui/worktreeTree';
import { WorktreeService } from './application/worktreeService';
import { ChangelistTreeProvider, type ChangelistFileNode, type ChangelistNode } from './ui/changelistTree';
import { ChangelistService } from './application/changelistService';
import { ShelfTreeProvider, type ShelfNode } from './ui/shelfTree';
import { ShelfService } from './application/shelfService';
import { ShelfStore } from './persistence/shelfStore';
import { LayoutStore } from './persistence/layoutStore';
import { CommitMessageStore } from './persistence/commitMessageStore';
import { VersionedJsonStore } from './persistence/versionedJsonStore';
import type { RepositoryChangelists } from './domain/changelist/changelistState';
import { BranchTreeProvider, type BranchNode } from './ui/branchTree';
import { BranchService } from './application/branchService';
import { FileHistoryController } from './ui/fileHistoryController';
import { CompareController } from './ui/compareController';
import { InteractiveRebaseService } from './application/interactiveRebaseService';
import { HostingService } from './application/hostingService';
import { CommitCheckRegistry, CommitChecksService, IndexCommitCheck } from './application/commitCheckRegistry';
import { DiagnosticsService } from './application/diagnosticsService';
import type { IdeaGitApi } from './api';
import { LogViewProvider } from './ui/logViewProvider';
import { CommitViewProvider } from './ui/commitViewProvider';
import { ChangesService } from './application/changesService';
import { RemoteService } from './application/remoteService';
import { OperationService } from './application/operationService';
import { EmptyContentProvider, EMPTY_SCHEME } from './ui/emptyContentProvider';
import { GitBlobContentProvider, GIT_BLOB_SCHEME } from './ui/gitBlobContentProvider';
import type { RepositoryId } from './domain/repository/repositoryId';
import { repositoryIdFromCommandArg } from './common/commandArgs';
import { repositoryNameFromUrl } from './domain/repository/repositoryName';

export async function activate(context: vscode.ExtensionContext): Promise<IdeaGitApi | undefined> {
  const channel = vscode.window.createOutputChannel('IdeaGit');
  const logger = new Logger(channel);
  context.subscriptions.push(logger);

  const config = vscode.workspace.getConfiguration('ideagit');
  const executable = config.get<string>('git.executable')?.trim() || 'git';
  const runner = new GitRunner(executable);

  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
  const version = await runner.run({ args: ['--version'], cwd });
  if (version.exitCode !== 0) {
    const detail = version.stderr.toString('utf8').trim() || `Git executable not found: ${executable}`;
    logger.error(detail);
    const action = await vscode.window.showErrorMessage(t('IdeaGit requires Git. {0}', detail), t('Open Settings'));
    if (action === t('Open Settings')) {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'ideagit.git.executable');
    }
    return undefined;
  }
  logger.info(version.stdout.toString('utf8').trim());

  const registry = new RepositoryRegistry(runner, logger);
  const refreshCoordinator = new RefreshCoordinator(registry, logger);
  const pageSize = config.get<number>('log.pageSize') ?? 50;
  const logService = new LogService(registry, pageSize);
  const commitActions = new CommitActionsService(registry, refreshCoordinator, logger);
  const stashService = new StashService(registry, refreshCoordinator, logger);
  const worktreeService = new WorktreeService(registry, refreshCoordinator, logger);
  const changelistFile = path.join((context.storageUri ?? context.globalStorageUri).fsPath, 'changelists.json');
  const changelistJson = new VersionedJsonStore<Record<string, RepositoryChangelists>>(changelistFile, () => ({}));
  // One-time migration from the old per-window workspaceState.
  const legacyChangelists = context.workspaceState.get<Record<string, RepositoryChangelists>>(
    'ideagit.changelists.v1',
  );
  if (legacyChangelists && Object.keys(legacyChangelists).length > 0 && changelistJson.readSync().version === 0) {
    await changelistJson.mutate((data) => ({ ...legacyChangelists, ...data }));
    await context.workspaceState.update('ideagit.changelists.v1', undefined);
  }
  const changelistService = new ChangelistService(changelistJson, registry, logger);
  const shelfService = new ShelfService(
    registry,
    refreshCoordinator,
    logger,
    new ShelfStore(context.globalStorageUri.fsPath),
    changelistService,
  );
  const branchService = new BranchService(registry, refreshCoordinator, logger);
  const fileHistory = new FileHistoryController(registry, logger);
  const compareController = new CompareController(registry, refreshCoordinator, logger);
  const interactiveRebase = new InteractiveRebaseService(registry, refreshCoordinator, logger);
  const hostingService = new HostingService(registry, logger);
  const commitCheckRegistry = new CommitCheckRegistry();
  commitCheckRegistry.register(new IndexCommitCheck());
  const commitChecks = new CommitChecksService(commitCheckRegistry);
  const diagnosticsService = new DiagnosticsService(
    registry,
    refreshCoordinator,
    runner,
    logger,
    context.extension.packageJSON.version as string,
  );
  const statusBar = new StatusBarController(registry, refreshCoordinator);
  const treeProvider = new RepositoriesTreeProvider(registry, refreshCoordinator, context.extensionUri);
  const treeView = vscode.window.createTreeView('ideagit.repositories', {
    treeDataProvider: treeProvider,
  });
  const stashTree = new StashTreeProvider(
    registry,
    stashService,
    refreshCoordinator,
    logger,
    context.extensionUri,
  );
  const stashView = vscode.window.createTreeView('ideagit.stashes', { treeDataProvider: stashTree });
  const worktreeTree = new WorktreeTreeProvider(registry, refreshCoordinator, context.extensionUri);
  const worktreeView = vscode.window.createTreeView('ideagit.worktrees', { treeDataProvider: worktreeTree });
  const changelistTree = new ChangelistTreeProvider(
    registry,
    changelistService,
    refreshCoordinator,
    logger,
    context.extensionUri,
  );
  const changelistView = vscode.window.createTreeView('ideagit.changelists', {
    treeDataProvider: changelistTree,
  });
  const shelfTree = new ShelfTreeProvider(registry, shelfService, logger, context.extensionUri);
  const shelfView = vscode.window.createTreeView('ideagit.shelves', { treeDataProvider: shelfTree });
  const branchTree = new BranchTreeProvider(registry, refreshCoordinator, context.extensionUri);
  const branchView = vscode.window.createTreeView('ideagit.branches', { treeDataProvider: branchTree });
  const layoutStore = new LayoutStore(context.workspaceState);
  const logView = new LogViewProvider(
    {
      registry,
      refresh: refreshCoordinator,
      logService,
      commitActions,
      layout: layoutStore,
      logger,
    },
    context.extensionUri,
  );
  const changesService = new ChangesService(registry);
  const remoteService = new RemoteService(registry, refreshCoordinator, logger);
  const operationService = new OperationService(registry, refreshCoordinator, logger);
  const commitView = new CommitViewProvider(
    {
      registry,
      changes: changesService,
      refresh: refreshCoordinator,
      commitChecks,
      layout: layoutStore,
      changelists: changelistService,
      messageStore: new CommitMessageStore(context.globalState),
      logger,
    },
    context.extensionUri,
  );

  // Per-repository operation state drives the `ideagit.operationInProgress`
  // context key used by the Continue/Abort menu items.
  const operationStates = new Map<RepositoryId, string>();
  const conflictRepositories = new Set<RepositoryId>();

  const refreshUris = (uris: readonly vscode.Uri[]): void => {
    const seen = new Set<RepositoryId>();
    for (const uri of uris) {
      if (uri.scheme !== 'file') continue;
      const repo = registry.findForPath(uri.fsPath);
      if (repo && !seen.has(repo.identity.repoId)) {
        seen.add(repo.identity.repoId);
        refreshCoordinator.requestRefresh(repo.identity.repoId);
      }
    }
  };

  context.subscriptions.push(
    registry,
    refreshCoordinator,
    statusBar,
    treeProvider,
    treeView,
    stashTree,
    stashView,
    worktreeTree,
    worktreeView,
    changelistService,
    changelistTree,
    changelistView,
    shelfService,
    shelfTree,
    shelfView,
    branchTree,
    branchView,
    logView,
    commitView,
    vscode.window.registerWebviewViewProvider(LogViewProvider.viewId, logView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(CommitViewProvider.viewId, commitView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.workspace.registerTextDocumentContentProvider(EMPTY_SCHEME, new EmptyContentProvider()),
    vscode.workspace.registerTextDocumentContentProvider(GIT_BLOB_SCHEME, new GitBlobContentProvider(registry)),
    vscode.commands.registerCommand('ideagit.openLog', async (arg?: unknown) => {
      const id = repositoryIdFromCommandArg(arg);
      if (id) statusBar.setRepository(id);
      await logView.show(id);
    }),
    vscode.commands.registerCommand('ideagit.toggleLog', async (repoId?: string) => {
      if (logView.isVisible()) {
        await vscode.commands.executeCommand('workbench.action.closePanel');
        return;
      }
      const id = repoId as RepositoryId | undefined;
      if (id) statusBar.setRepository(id);
      await logView.show(id);
    }),
    vscode.commands.registerCommand('ideagit.openCommit', async (arg?: unknown) => {
      const id = repositoryIdFromCommandArg(arg);
      if (id) statusBar.setRepository(id);
      await commitView.show(id);
    }),
    vscode.commands.registerCommand('ideagit.refreshRepository', () => {
      for (const entry of registry.all()) void refreshCoordinator.refresh(entry.identity.repoId);
      logView.refresh();
    }),
    vscode.commands.registerCommand('ideagit.fetch', (arg?: unknown) => remoteService.fetch(repositoryIdFromCommandArg(arg)),
    ),
    vscode.commands.registerCommand('ideagit.fetchAll', () => remoteService.fetchAll()),
    vscode.commands.registerCommand('ideagit.pullAll', () => remoteService.pullAll()),
    vscode.commands.registerCommand('ideagit.pushAll', () => remoteService.pushAll()),
    vscode.commands.registerCommand('ideagit.push', (arg?: unknown) => remoteService.push(repositoryIdFromCommandArg(arg)),
    ),
    vscode.commands.registerCommand('ideagit.pull', (arg?: unknown) => remoteService.pull(repositoryIdFromCommandArg(arg)),
    ),
    vscode.commands.registerCommand('ideagit.continueOperation', (repoId?: string) =>
      operationService.continueOperation(repoId as RepositoryId | undefined),
    ),
    vscode.commands.registerCommand('ideagit.abortOperation', (repoId?: string) =>
      operationService.abortOperation(repoId as RepositoryId | undefined),
    ),
    vscode.commands.registerCommand('ideagit.conflict.next', () => commitView.navigateConflict(1)),
    vscode.commands.registerCommand('ideagit.conflict.previous', () => commitView.navigateConflict(-1)),
    vscode.commands.registerCommand('ideagit.openConflictMerge', (repoId: RepositoryId, filePath: string) =>
      commitView.openConflict(repoId, filePath),
    ),
    vscode.commands.registerCommand('ideagit.skipOperation', (repoId?: string) =>
      operationService.skipOperation(repoId as RepositoryId | undefined),
    ),
    vscode.commands.registerCommand('ideagit.stash.create', () => stashService.create()),
    vscode.commands.registerCommand('ideagit.stash.apply', (node?: StashNode) =>
      stashService.apply(node ? { repoId: node.stash.repoId, selector: node.stash.selector } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.stash.pop', (node?: StashNode) =>
      stashService.pop(node ? { repoId: node.stash.repoId, selector: node.stash.selector } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.stash.drop', (node?: StashNode) =>
      stashService.drop(node ? { repoId: node.stash.repoId, selector: node.stash.selector } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.stash.refresh', () => stashTree.refresh()),
    vscode.commands.registerCommand('ideagit.stash.preview', (node?: StashNode) =>
      stashService.preview(node ? { repoId: node.stash.repoId, selector: node.stash.selector } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.stash.applyFile', (node?: StashFileNode) =>
      stashService.applyFile(
        node ? { repoId: node.stash.repoId, selector: node.stash.selector, path: node.change.path } : undefined,
      ),
    ),
    vscode.commands.registerCommand('ideagit.worktree.create', () => worktreeService.create()),
    vscode.commands.registerCommand('ideagit.worktree.open', (node?: WorktreeNode) =>
      worktreeService.open(node ? { repoId: node.worktree.repoId, path: node.worktree.path } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.worktree.remove', (node?: WorktreeNode) =>
      worktreeService.remove(node ? { repoId: node.worktree.repoId, path: node.worktree.path } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.worktree.refresh', () => worktreeTree.refresh()),
    vscode.commands.registerCommand('ideagit.worktree.prune', () => worktreeService.prune()),
    vscode.commands.registerCommand('ideagit.worktree.lock', (node?: WorktreeNode) =>
      worktreeService.lock(node ? { repoId: node.worktree.repoId, path: node.worktree.path } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.worktree.unlock', (node?: WorktreeNode) =>
      worktreeService.unlock(node ? { repoId: node.worktree.repoId, path: node.worktree.path } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.changelist.create', (repoId?: string) =>
      changelistService.create(repoId as RepositoryId | undefined),
    ),
    vscode.commands.registerCommand('ideagit.changelist.rename', (node?: ChangelistNode) =>
      changelistService.rename(node ? { repoId: node.repoId, listId: node.list.id } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.changelist.delete', (node?: ChangelistNode) =>
      changelistService.remove(node ? { repoId: node.repoId, listId: node.list.id } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.changelist.setActive', (node?: ChangelistNode) =>
      changelistService.setActive(node ? { repoId: node.repoId, listId: node.list.id } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.changelist.moveFile', (node?: ChangelistFileNode) =>
      changelistService.moveFile(node ? { repoId: node.repoId, path: node.change.path } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.changelist.refresh', () => changelistTree.refresh()),
    vscode.commands.registerCommand('ideagit.shelf.create', () => shelfService.create()),
    vscode.commands.registerCommand('ideagit.shelf.apply', (node?: ShelfNode) => shelfService.apply(node?.shelf)),
    vscode.commands.registerCommand('ideagit.shelf.preview', (node?: ShelfNode) =>
      shelfService.preview(node?.shelf),
    ),
    vscode.commands.registerCommand('ideagit.shelf.delete', (node?: ShelfNode) => shelfService.remove(node?.shelf)),
    vscode.commands.registerCommand('ideagit.shelf.applyFile', (node?: ShelfNode) =>
      shelfService.applyFile(node?.shelf),
    ),
    vscode.commands.registerCommand('ideagit.shelf.exportPatch', (node?: ShelfNode) =>
      shelfService.exportPatch(node?.shelf),
    ),
    vscode.commands.registerCommand('ideagit.shelf.importPatch', () => shelfService.importPatch()),
    vscode.commands.registerCommand('ideagit.shelf.refresh', () => shelfTree.refresh()),
    vscode.commands.registerCommand('ideagit.branch.create', () => branchService.create()),
    vscode.commands.registerCommand('ideagit.branch.checkout', (node?: BranchNode) =>
      branchService.checkout(
        node
          ? {
              repoId: node.repoId,
              branchName: node.ref.shortName,
              ...(node.ref.kind === 'remote' || node.ref.kind === 'tag' || node.ref.kind === 'branch'
                ? { kind: node.ref.kind }
                : {}),
            }
          : undefined,
      ),
    ),
    vscode.commands.registerCommand('ideagit.branch.rename', (node?: BranchNode) =>
      branchService.rename(node ? { repoId: node.repoId, branchName: node.ref.shortName } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.branch.delete', (node?: BranchNode) =>
      branchService.remove(node ? { repoId: node.repoId, branchName: node.ref.shortName } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.branch.refresh', () => branchTree.refresh()),
    vscode.commands.registerCommand('ideagit.branch.merge', (node?: BranchNode) =>
      branchService.merge(node ? { repoId: node.repoId, branchName: node.ref.shortName } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.branch.rebase', (node?: BranchNode) =>
      branchService.rebase(node ? { repoId: node.repoId, branchName: node.ref.shortName } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.branch.setUpstream', (node?: BranchNode) =>
      branchService.setUpstream(node ? { repoId: node.repoId, branchName: node.ref.shortName } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.branch.unsetUpstream', (node?: BranchNode) =>
      branchService.unsetUpstream(node ? { repoId: node.repoId, branchName: node.ref.shortName } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.fileHistory', (uri?: vscode.Uri) => fileHistory.showHistory(uri)),
    vscode.commands.registerCommand('ideagit.blame', (uri?: vscode.Uri) => fileHistory.showBlame(uri)),
    vscode.commands.registerCommand('ideagit.compareRefs', (node?: BranchNode) =>
      compareController.compare(node ? { repoId: node.repoId, ref: node.ref.shortName } : undefined),
    ),
    vscode.commands.registerCommand('ideagit.openRepositoryPage', (repoId?: string) =>
      hostingService.openRepositoryPage(repoId as RepositoryId | undefined),
    ),
    vscode.commands.registerCommand('ideagit.openCommitPage', (repoId?: string, hash?: string) =>
      hostingService.openCommitPage(repoId as RepositoryId | undefined, hash),
    ),
    vscode.commands.registerCommand('ideagit.openPullRequest', (node?: BranchNode) =>
      hostingService.openPullRequestPage(node?.repoId, node && node.ref.kind === 'branch' ? node.ref.shortName : undefined),
    ),
    vscode.commands.registerCommand('ideagit.openFilePage', (repoId?: string, ref?: string, filePath?: string) =>
      hostingService.openFilePage(repoId as RepositoryId | undefined, ref, filePath),
    ),
    vscode.commands.registerCommand('ideagit.initRepository', async () => {
      const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
      const name = await vscode.window.showInputBox({
        title: t('Initialize Repository'),
        prompt: t('Default branch name'),
        value: 'main',
        ignoreFocusOut: true,
        validateInput: async (value) => {
          const trimmed = value.trim();
          if (!trimmed) return t('Branch name is required');
          const check = await runner.run({ args: ['check-ref-format', '--branch', trimmed], cwd });
          return check.exitCode === 0 ? undefined : t('Invalid branch name');
        },
      });
      if (!name) return;
      try {
        if (await registry.initializeRepository(name.trim())) {
          void vscode.window.showInformationMessage(t('Repository initialized.'));
        }
      } catch (error) {
        logger.error('Initialize repository failed', error);
        void vscode.window.showErrorMessage(
          t('Initialize repository failed: {0}', error instanceof Error ? error.message : String(error)),
        );
      }
    }),
    vscode.commands.registerCommand('ideagit.openRepositoryFolder', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: t('Open Folder'),
      });
      const folder = picked?.[0];
      if (folder) await vscode.commands.executeCommand('vscode.openFolder', folder);
    }),
    vscode.commands.registerCommand('ideagit.cloneRepository', async () => {
      const url = await vscode.window.showInputBox({
        title: t('Clone Repository'),
        prompt: t('Repository URL'),
        ignoreFocusOut: true,
        validateInput: (value) => (value.trim() ? undefined : t('Repository URL is required')),
      });
      if (!url) return;

      const parent = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: t('Clone Here'),
      });
      const parentDir = parent?.[0];
      if (!parentDir) return;

      const name = await vscode.window.showInputBox({
        title: t('Clone Repository'),
        prompt: t('Folder name'),
        value: repositoryNameFromUrl(url),
        ignoreFocusOut: true,
        validateInput: (value) => (value.trim() ? undefined : t('Folder name is required')),
      });
      if (!name) return;

      const target = vscode.Uri.joinPath(parentDir, name.trim());
      const exists = await vscode.workspace.fs.stat(target).then(
        () => true,
        () => false,
      );
      if (exists) {
        let entries: [string, vscode.FileType][] = [];
        try {
          entries = await vscode.workspace.fs.readDirectory(target);
        } catch {
          entries = [];
        }
        if (entries.length > 0) {
          void vscode.window.showErrorMessage(t('Target folder already exists and is not empty: {0}', target.fsPath));
          return;
        }
      }

      const controller = new AbortController();
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: t('Cloning {0}…', url.trim()),
          cancellable: true,
        },
        async (_progress, token) => {
          token.onCancellationRequested(() => controller.abort());
          try {
            await registry.cloneRepository(url.trim(), target.fsPath, controller.signal);
          } catch (error) {
            if (!controller.signal.aborted) {
              void vscode.window.showErrorMessage(
                t('Clone failed: {0}', error instanceof Error ? error.message : String(error)),
              );
            }
            return;
          }
        },
      );
      if (controller.signal.aborted) return;
      const action = await vscode.window.showInformationMessage(t('Cloned into {0}.', target.fsPath), t('Open'));
      if (action === t('Open')) await vscode.commands.executeCommand('vscode.openFolder', target);
    }),
    vscode.commands.registerCommand(
      'ideagit.interactiveRebase',
      (repoId?: RepositoryId, base?: string) => interactiveRebase.start(repoId, base),
    ),
    vscode.commands.registerCommand('ideagit.showDiagnostics', () => diagnosticsService.show()),
    vscode.commands.registerCommand('ideagit.exportDiagnostics', () => diagnosticsService.exportToFile()),
    vscode.workspace.onDidSaveTextDocument((document) => refreshUris([document.uri])),
    vscode.workspace.onDidCreateFiles((event) => refreshUris(event.files)),
    vscode.workspace.onDidDeleteFiles((event) => refreshUris(event.files)),
    vscode.workspace.onDidRenameFiles((event) => refreshUris(event.files.flatMap((file) => [file.oldUri, file.newUri]))),
    vscode.window.onDidChangeWindowState((windowState) => {
      if (!windowState.focused) return;
      for (const entry of registry.all()) void refreshCoordinator.refresh(entry.identity.repoId);
    }),
    refreshCoordinator.onDidSnapshot((snapshot) => {
      if (snapshot.operation.kind === 'idle') operationStates.delete(snapshot.repoId);
      else operationStates.set(snapshot.repoId, snapshot.operation.kind);
      const kinds = [...operationStates.values()];
      void vscode.commands.executeCommand('setContext', 'ideagit.operationInProgress', kinds.length > 0);
      void vscode.commands.executeCommand(
        'setContext',
        'ideagit.canSkipOperation',
        kinds.some((kind) => kind === 'rebase' || kind === 'cherry-pick' || kind === 'revert'),
      );
      if (snapshot.changes.merge > 0) conflictRepositories.add(snapshot.repoId);
      else conflictRepositories.delete(snapshot.repoId);
      void vscode.commands.executeCommand('setContext', 'ideagit.hasConflicts', conflictRepositories.size > 0);
    }),
  );

  logger.info(`IdeaGit activated (git: ${executable})`);
  logger.info(
    `Workspace roots: ${(vscode.workspace.workspaceFolders ?? [])
      .map((folder) => path.normalize(folder.uri.fsPath))
      .join(', ') || '(none)'}`,
  );
  await registry.initialize();

  return {
    registerCommitCheckProvider: (provider) => {
      const remove = commitCheckRegistry.register(provider);
      return new vscode.Disposable(remove);
    },
  };
}

export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}
