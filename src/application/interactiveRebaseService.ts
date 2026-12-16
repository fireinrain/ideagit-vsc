import * as vscode from 'vscode';
import { t } from '../common/i18n';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry, RegisteredRepository } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import type { ParsedLogEntry } from '../git/parsers/log';
import { pickRepository } from './repositoryPicker';
import { buildRebaseTodo, moveItem, summarizeActions, validateTodo, type RebaseAction } from './rebaseTodo';

/**
 * Interactive rebase without leaving the extension: the todo list is collected
 * through QuickPicks, written to a temporary file, and injected through a
 * fixed sequence-editor script. Supports pick/edit/reword/squash/fixup/drop;
 * reordering is not supported yet.
 */
export class InteractiveRebaseService {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly logger: Logger,
  ) {}

  async start(candidate?: RepositoryId, base?: string): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const status = await entry.git.status();
    if (status.changes.length > 0) {
      void vscode.window.showErrorMessage(
        t('Interactive rebase requires a clean working tree. Commit or stash your changes first.'),
      );
      return;
    }
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        t('Cannot start a rebase while a {0} operation is in progress.', operation.kind),
      );
      return;
    }

    const chosenBase = base ?? (await this.pickBase(entry));
    if (!chosenBase) return;

    let commits: ParsedLogEntry[];
    try {
      commits = await entry.git.commitsSince(chosenBase, 100);
    } catch (error) {
      this.fail(t('Cannot read commits'), error);
      return;
    }
    if (commits.length === 0) {
      void vscode.window.showInformationMessage(t('No commits to rebase above that base.'));
      return;
    }

    const actions = await this.chooseActions(commits);
    if (!actions) return;

    const rewordMessages = new Map<string, string>();
    for (const commit of commits) {
      if (actions.get(commit.hash) !== 'reword') continue;
      const [subject = '', ...bodyLines] = commit.message.split('\n');
      const next = await vscode.window.showInputBox({
        title: t('Reword {0}', commit.hash.slice(0, 8)),
        prompt: t('New commit subject (the body is preserved)'),
        value: subject,
        ignoreFocusOut: true,
      });
      if (next === undefined) return;
      const body = bodyLines.join('\n');
      rewordMessages.set(commit.hash, body ? `${next}\n${body}` : next);
    }

    const ordered = await this.maybeReorder(commits, actions);

    const invalid = validateTodo(buildRebaseTodo(ordered, actions, (hash) => `<${hash.slice(0, 8)}>`));
    if (invalid) {
      void vscode.window.showErrorMessage(invalid);
      return;
    }

    const confirmation = await vscode.window.showWarningMessage(
      t('Rewrite {0} commit(s)? {1}. This rewrites local history; published commits would need a force push.', commits.length, summarizeActions(actions)),
      { modal: true },
      t('Rebase'),
    );
    if (confirmation !== t('Rebase')) return;

    await this.execute(entry, chosenBase, ordered, actions, rewordMessages);
  }

  private async maybeReorder(
    commits: ParsedLogEntry[],
    actions: Map<string, RebaseAction>,
  ): Promise<ParsedLogEntry[]> {
    const choice = await vscode.window.showQuickPick(
      [
        { label: t('Keep order'), value: false },
        { label: t('Reorder commits…'), value: true },
      ],
      { placeHolder: t('Adjust commit order before rebasing?') },
    );
    if (!choice || !choice.value) return commits;
    return this.reorderCommits(commits, actions);
  }

  private async reorderCommits(
    commits: ParsedLogEntry[],
    actions: Map<string, RebaseAction>,
  ): Promise<ParsedLogEntry[]> {
    interface ReorderItem extends vscode.QuickPickItem {
      index: number;
      buttons: vscode.QuickInputButton[];
    }

    let ordered = [...commits];
    const buildItems = (): ReorderItem[] =>
      ordered.map((commit, index) => ({
        label: `${index + 1}. ${actions.get(commit.hash) ?? 'pick'} ${commit.hash.slice(0, 8)} ${commit.message.split('\n')[0] ?? ''}`,
        index,
        buttons: [
          { iconPath: new vscode.ThemeIcon('arrow-up'), tooltip: t('Move up') },
          { iconPath: new vscode.ThemeIcon('arrow-down'), tooltip: t('Move down') },
        ],
      }));

    const quickPick = vscode.window.createQuickPick<ReorderItem>();
    quickPick.title = t('Reorder Commits');
    quickPick.placeholder = t('Use the arrow buttons to move commits, then press Enter');
    quickPick.items = buildItems();

    return new Promise<ParsedLogEntry[]>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        resolve(ordered);
        quickPick.dispose();
      };
      quickPick.onDidTriggerItemButton((event) => {
        const target = event.button === event.item.buttons[0] ? event.item.index - 1 : event.item.index + 1;
        ordered = moveItem(ordered, event.item.index, target);
        quickPick.items = buildItems();
      });
      quickPick.onDidAccept(finish);
      quickPick.onDidHide(finish);
      quickPick.show();
    });
  }

  private async pickBase(entry: RegisteredRepository): Promise<string | undefined> {
    const snapshot = this.refresh.getSnapshot(entry.identity.repoId);
    const recent = await entry.git.logPage({}, 0, 50);
    const items = [
      ...(snapshot?.refs ?? [])
        .filter((ref) => ref.kind !== 'other')
        .map((ref) => ({ label: ref.shortName, description: ref.kind, ref: ref.shortName })),
      ...recent.map((commit) => ({
        label: `${commit.hash.slice(0, 8)} ${commit.message.split('\n')[0] ?? ''}`,
        description: t('commit'),
        ref: commit.hash,
      })),
    ];
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: t('Rebase commits after this base'),
      matchOnDescription: true,
    });
    return picked?.ref;
  }

  private async chooseActions(commits: ParsedLogEntry[]): Promise<Map<string, RebaseAction> | undefined> {
    const newestFirst = [...commits].reverse();

    const drops = await this.multiPick(newestFirst, t('Commits to DROP (discarded from the branch)'));
    if (!drops) return undefined;
    const afterDrop = newestFirst.filter((commit) => !drops.has(commit.hash));

    const squashes = await this.multiPick(afterDrop, t('Commits to SQUASH into the previous commit'));
    if (!squashes) return undefined;
    const afterSquash = afterDrop.filter((commit) => !squashes.has(commit.hash));

    const fixups = await this.multiPick(afterSquash, t('Commits to FIXUP into the previous commit'));
    if (!fixups) return undefined;
    const afterFixup = afterSquash.filter((commit) => !fixups.has(commit.hash));

    const rewords = await this.multiPick(afterFixup, t('Commits to REWORD (edit the message)'));
    if (!rewords) return undefined;
    const afterReword = afterFixup.filter((commit) => !rewords.has(commit.hash));

    const edits = await this.multiPick(afterReword, t('Commits to EDIT (stop to amend)'));
    if (!edits) return undefined;

    const actions = new Map<string, RebaseAction>();
    for (const commit of commits) {
      actions.set(
        commit.hash,
        drops.has(commit.hash)
          ? 'drop'
          : squashes.has(commit.hash)
            ? 'squash'
            : fixups.has(commit.hash)
              ? 'fixup'
              : rewords.has(commit.hash)
                ? 'reword'
                : edits.has(commit.hash)
                  ? 'edit'
                  : 'pick',
      );
    }
    return actions;
  }

  private async multiPick(
    commits: ParsedLogEntry[],
    placeHolder: string,
  ): Promise<Set<string> | undefined> {
    if (commits.length === 0) return new Set();
    const picked = await vscode.window.showQuickPick(
      commits.map((commit) => ({
        label: `${commit.hash.slice(0, 8)} ${commit.message.split('\n')[0] ?? ''}`,
        description: commit.authorName,
        hash: commit.hash,
      })),
      { canPickMany: true, placeHolder },
    );
    return picked ? new Set(picked.map((item) => item.hash)) : undefined;
  }

  private async execute(
    entry: RegisteredRepository,
    base: string,
    commits: ParsedLogEntry[],
    actions: Map<string, RebaseAction>,
    rewordMessages: Map<string, string>,
  ): Promise<void> {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ideagit-rebase-'));
    const todoFile = path.join(tempDir, 'todo');
    const script = path.join(tempDir, 'sequence-editor.sh');
    try {
      const messageFiles = new Map<string, string>();
      for (const [hash, message] of rewordMessages) {
        const file = path.join(tempDir, `reword-${hash}.txt`);
        await fs.writeFile(file, message, 'utf8');
        messageFiles.set(hash, file);
      }
      const todo = buildRebaseTodo(
        commits,
        actions,
        (hash) => messageFiles.get(hash) ?? path.join(tempDir, `reword-${hash}.txt`),
      );
      await fs.writeFile(todoFile, `${todo.join('\n')}\n`, 'utf8');
      await fs.writeFile(script, '#!/bin/sh\ncat "$IDEAGIT_TODO_FILE" > "$1"\n', 'utf8');
      await fs.chmod(script, 0o755);

      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: t('Interactive rebase…') },
        async () => {
          try {
            await entry.git.rebaseWithSequenceEditor(base, {
              GIT_SEQUENCE_EDITOR: script,
              GIT_EDITOR: 'true',
              IDEAGIT_TODO_FILE: todoFile,
            });
          } catch (error) {
            const after = await entry.git.operationState();
            if (after.kind !== 'idle') {
              await this.refresh.refresh(entry.identity.repoId);
              const choice = await vscode.window.showWarningMessage(
                after.conflicts > 0
                  ? t('Rebase stopped with {0} conflicts ({1} file(s)). Resolve them, then continue, skip or abort.', after.kind, after.conflicts)
                  : t('Rebase stopped with {0} conflicts. Resolve them, then continue, skip or abort.', after.kind),
                t('Open Git Log'),
              );
              if (choice === t('Open Git Log')) {
                await vscode.commands.executeCommand('ideagit.openLog', entry.identity.repoId);
              }
              return;
            }
            this.fail(t('Interactive rebase failed'), error);
            return;
          }
        },
      );

      await this.refresh.refresh(entry.identity.repoId);
      const after = await entry.git.operationState();
      if (after.kind !== 'idle') {
        void vscode.window.showInformationMessage(
          t('Rebase stopped for editing. Amend the commit, then use Continue or Abort.'),
        );
      } else {
        vscode.window.setStatusBarMessage(t('Interactive rebase completed'), 3000);
      }
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    void vscode.window.showErrorMessage(t('{0}: {1}', title, error instanceof Error ? error.message : String(error)));
  }
}
