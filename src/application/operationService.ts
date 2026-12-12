import * as vscode from 'vscode';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import type { ConflictOperationKind } from '../git/gitRepository';
import type { OperationState } from '../domain/operation/operationState';
import { pickRepository } from './repositoryPicker';

/**
 * Continue/Abort for merge, rebase, cherry-pick and revert.
 *
 * Continue is only allowed when Git reports no unmerged entries: the user
 * marking a file resolved is not trusted, the index is. A continued operation
 * that hits the next conflict keeps its state and is reported as such.
 */
export class OperationService {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly logger: Logger,
  ) {}

  async continueOperation(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const status = await entry.git.status();
    const operation = await entry.git.operationState(status);
    if (operation.kind === 'sequencer') {
      void vscode.window.showErrorMessage(
        'A Git sequencer operation is in progress but its kind could not be determined. Use the Git CLI to continue or abort.',
      );
      return;
    }
    const kind = toConflictKind(operation);
    if (!kind) {
      void vscode.window.showInformationMessage('No Git operation in progress.');
      return;
    }

    const conflicts = status.changes.filter((change) => change.conflicted).length;
    if (conflicts > 0) {
      const action = await vscode.window.showWarningMessage(
        `${conflicts} unresolved conflict(s) remain. Resolve and stage them before continuing.`,
        'Open Git Log',
      );
      if (action === 'Open Git Log') await vscode.commands.executeCommand('ideagit.openLog', entry.identity.repoId);
      return;
    }

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Continuing ${kind}…` },
      async () => {
        try {
          await entry.git.continueOperation(kind);
        } catch (error) {
          // A non-zero exit can simply mean "next conflict".
          const after = await entry.git.operationState();
          if (after.kind !== 'idle') {
            void vscode.window.showWarningMessage(
              `${kind} stopped again (${after.conflicts} conflict(s)). Resolve and continue, or abort.`,
            );
          } else {
            this.fail(`Cannot continue ${kind}`, error);
          }
          return;
        }
      },
    );

    await this.refresh.refresh(entry.identity.repoId);
    const after = await entry.git.operationState();
    if (after.kind === 'idle') vscode.window.setStatusBarMessage(`${kind} completed`, 3000);
    else void vscode.window.showWarningMessage(`${kind} is still in progress (${after.conflicts} conflict(s)).`);
  }

  async abortOperation(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const operation = await entry.git.operationState();
    if (operation.kind === 'sequencer') {
      void vscode.window.showErrorMessage(
        'A Git sequencer operation is in progress but its kind could not be determined. Use the Git CLI to continue or abort.',
      );
      return;
    }
    const kind = toConflictKind(operation);
    if (!kind) {
      void vscode.window.showInformationMessage('No Git operation in progress.');
      return;
    }

    const confirmation = await vscode.window.showWarningMessage(
      `Abort the in-progress ${kind}? This restores the pre-operation state and discards conflict resolutions.`,
      { modal: true },
      'Abort',
    );
    if (confirmation !== 'Abort') return;

    try {
      await entry.git.abortOperation(kind);
    } catch (error) {
      this.fail(`Cannot abort ${kind}`, error);
      return;
    }

    await this.refresh.refresh(entry.identity.repoId);
    const after = await entry.git.operationState();
    if (after.kind === 'idle') vscode.window.setStatusBarMessage(`${kind} aborted`, 3000);
    else void vscode.window.showWarningMessage(`Abort did not finish; ${after.kind} is still in progress.`);
  }

  async skipOperation(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const operation = await entry.git.operationState();
    if (operation.kind === 'merge') {
      void vscode.window.showInformationMessage('A merge cannot be skipped. Resolve the conflicts or abort the merge.');
      return;
    }
    if (operation.kind === 'sequencer') {
      void vscode.window.showErrorMessage(
        'A Git sequencer operation is in progress but its kind could not be determined. Use the Git CLI to skip it.',
      );
      return;
    }
    if (operation.kind === 'idle') {
      void vscode.window.showInformationMessage('No Git operation in progress.');
      return;
    }

    const kind = operation.kind;
    const confirmation = await vscode.window.showWarningMessage(
      `Skip the current ${kind} step? The changes of the current commit will be dropped from this operation.`,
      { modal: true },
      'Skip',
    );
    if (confirmation !== 'Skip') return;

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Skipping ${kind} step…` },
      async () => {
        try {
          await entry.git.skipOperation(kind);
        } catch (error) {
          // A non-zero exit can mean "next conflict" rather than failure.
          const after = await entry.git.operationState();
          if (after.kind !== 'idle') {
            void vscode.window.showWarningMessage(
              `${kind} stopped again (${after.conflicts} conflict(s)). Resolve and continue, skip again, or abort.`,
            );
          } else {
            this.fail(`Cannot skip ${kind}`, error);
          }
          return;
        }
      },
    );

    await this.refresh.refresh(entry.identity.repoId);
    const after = await entry.git.operationState();
    if (after.kind === 'idle') vscode.window.setStatusBarMessage(`${kind} finished after skip`, 3000);
    else void vscode.window.showWarningMessage(`${kind} is still in progress (${after.conflicts} conflict(s)).`);
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`${title}: ${message}`);
  }
}

function toConflictKind(operation: OperationState): ConflictOperationKind | undefined {
  switch (operation.kind) {
    case 'merge':
      return 'merge';
    case 'rebase':
      return 'rebase';
    case 'cherry-pick':
      return 'cherry-pick';
    case 'revert':
      return 'revert';
    default:
      return undefined;
  }
}
