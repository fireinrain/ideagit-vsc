import * as vscode from 'vscode';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry, RegisteredRepository } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import type { ParsedLogEntry } from '../git/parsers/log';
import { pickRepository } from './repositoryPicker';

type RebaseAction = 'pick' | 'edit' | 'squash' | 'fixup' | 'drop';

/**
 * Interactive rebase without leaving the extension: the todo list is collected
 * through QuickPicks, written to a temporary file, and injected through a
 * fixed sequence-editor script. Supports pick/edit/squash/fixup/drop; reword
 * and reordering are not in this first version.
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
        'Interactive rebase requires a clean working tree. Commit or stash your changes first.',
      );
      return;
    }
    const operation = await entry.git.operationState(status);
    if (operation.kind !== 'idle') {
      void vscode.window.showErrorMessage(
        `Cannot start a rebase while a ${operation.kind} operation is in progress.`,
      );
      return;
    }

    const chosenBase = base ?? (await this.pickBase(entry));
    if (!chosenBase) return;

    let commits: ParsedLogEntry[];
    try {
      commits = await entry.git.commitsSince(chosenBase, 100);
    } catch (error) {
      this.fail('Cannot read commits', error);
      return;
    }
    if (commits.length === 0) {
      void vscode.window.showInformationMessage('No commits to rebase above that base.');
      return;
    }

    const actions = await this.chooseActions(commits);
    if (!actions) return;
    const todo = commits.map(
      (commit) => `${actions.get(commit.hash) ?? 'pick'} ${commit.hash} ${commit.message.split('\n')[0] ?? ''}`,
    );
    const invalid = validateTodo(todo);
    if (invalid) {
      void vscode.window.showErrorMessage(invalid);
      return;
    }

    const confirmation = await vscode.window.showWarningMessage(
      `Rewrite ${commits.length} commit(s)? ${summarize(todo)}. This rewrites local history; published commits would need a force push.`,
      { modal: true },
      'Rebase',
    );
    if (confirmation !== 'Rebase') return;

    await this.execute(entry, chosenBase, todo);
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
        description: 'commit',
        ref: commit.hash,
      })),
    ];
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Rebase commits after this base',
      matchOnDescription: true,
    });
    return picked?.ref;
  }

  private async chooseActions(commits: ParsedLogEntry[]): Promise<Map<string, RebaseAction> | undefined> {
    const newestFirst = [...commits].reverse();

    const drops = await this.multiPick(newestFirst, 'Commits to DROP (discarded from the branch)');
    if (!drops) return undefined;
    const afterDrop = newestFirst.filter((commit) => !drops.has(commit.hash));

    const squashes = await this.multiPick(afterDrop, 'Commits to SQUASH into the previous commit');
    if (!squashes) return undefined;
    const afterSquash = afterDrop.filter((commit) => !squashes.has(commit.hash));

    const fixups = await this.multiPick(afterSquash, 'Commits to FIXUP into the previous commit');
    if (!fixups) return undefined;
    const afterFixup = afterSquash.filter((commit) => !fixups.has(commit.hash));

    const edits = await this.multiPick(afterFixup, 'Commits to EDIT (stop to amend)');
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

  private async execute(entry: RegisteredRepository, base: string, todo: string[]): Promise<void> {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ideagit-rebase-'));
    const todoFile = path.join(tempDir, 'todo');
    const script = path.join(tempDir, 'sequence-editor.sh');
    try {
      await fs.writeFile(todoFile, `${todo.join('\n')}\n`, 'utf8');
      await fs.writeFile(script, '#!/bin/sh\ncat "$IDEAGIT_TODO_FILE" > "$1"\n', 'utf8');
      await fs.chmod(script, 0o755);

      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Interactive rebase…' },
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
                `Rebase stopped with ${after.kind} conflicts${after.conflicts > 0 ? ` (${after.conflicts} file(s))` : ''}. Resolve them, then continue, skip or abort.`,
                'Open Git Log',
              );
              if (choice === 'Open Git Log') {
                await vscode.commands.executeCommand('ideagit.openLog', entry.identity.repoId);
              }
              return;
            }
            this.fail('Interactive rebase failed', error);
            return;
          }
        },
      );

      await this.refresh.refresh(entry.identity.repoId);
      const after = await entry.git.operationState();
      if (after.kind !== 'idle') {
        void vscode.window.showInformationMessage(
          'Rebase stopped for editing. Amend the commit, then use Continue or Abort.',
        );
      } else {
        vscode.window.setStatusBarMessage('Interactive rebase completed', 3000);
      }
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    void vscode.window.showErrorMessage(`${title}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function validateTodo(todo: string[]): string | undefined {
  const kept = todo.filter((line) => !line.startsWith('drop '));
  if (kept.length === 0) return 'Cannot drop every commit in the rebase.';
  const first = kept[0] as string;
  if (first.startsWith('squash ') || first.startsWith('fixup ')) {
    return 'The first remaining commit cannot be squashed or fixed up: there is no previous commit.';
  }
  return undefined;
}

function summarize(todo: string[]): string {
  const counts = new Map<string, number>();
  for (const line of todo) {
    const action = line.split(' ')[0] ?? 'pick';
    counts.set(action, (counts.get(action) ?? 0) + 1);
  }
  return [...counts].map(([action, count]) => `${count} ${action}`).join(', ');
}
