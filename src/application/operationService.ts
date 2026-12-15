import * as vscode from 'vscode';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { Logger } from '../common/logger';
import type { ConflictOperationKind } from '../git/gitRepository';
import type { OperationState } from '../domain/operation/operationState';
import { pickRepository } from './repositoryPicker';
import { t } from '../common/i18n';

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
        t('A Git sequencer operation is in progress but its kind could not be determined. Use the Git CLI to continue or abort.'),
      );
      return;
    }
    const kind = toConflictKind(operation);
    if (!kind) {
      void vscode.window.showInformationMessage(t('No Git operation in progress.'));
      return;
    }

    const conflicts = status.changes.filter((change) => change.conflicted).length;
    if (conflicts > 0) {
      const action = await vscode.window.showWarningMessage(
        t('{0} unresolved conflict(s) remain. Resolve and stage them before continuing.', conflicts),
        t('Open Git Log'),
      );
      if (action === t('Open Git Log')) await vscode.commands.executeCommand('ideagit.openLog', entry.identity.repoId);
      return;
    }

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: t('Continuing {0}…', kind) },
      async () => {
        try {
          await entry.git.continueOperation(kind);
        } catch (error) {
          // A non-zero exit can simply mean "next conflict".
          const after = await entry.git.operationState();
          if (after.kind !== 'idle') {
            void vscode.window.showWarningMessage(
              t('{0} stopped again ({1} conflict(s)). Resolve and continue, or abort.', kind, after.conflicts),
            );
          } else {
            this.fail(t('Cannot continue {0}', kind), error);
          }
          return;
        }
      },
    );

    await this.refresh.refresh(entry.identity.repoId);
    const after = await entry.git.operationState();
    if (after.kind === 'idle') vscode.window.setStatusBarMessage(t('{0} completed', kind), 3000);
    else void vscode.window.showWarningMessage(t('{0} is still in progress ({1} conflict(s)).', kind, after.conflicts));
  }

  async abortOperation(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const operation = await entry.git.operationState();
    if (operation.kind === 'sequencer') {
      void vscode.window.showErrorMessage(
        t('A Git sequencer operation is in progress but its kind could not be determined. Use the Git CLI to continue or abort.'),
      );
      return;
    }
    const kind = toConflictKind(operation);
    if (!kind) {
      void vscode.window.showInformationMessage(t('No Git operation in progress.'));
      return;
    }

    const confirmation = await vscode.window.showWarningMessage(
      t('Abort the in-progress {0}? This restores the pre-operation state and discards conflict resolutions.', kind),
      { modal: true },
      t('Abort'),
    );
    if (confirmation !== t('Abort')) return;

    try {
      await entry.git.abortOperation(kind);
    } catch (error) {
      this.fail(t('Cannot abort {0}', kind), error);
      return;
    }

    await this.refresh.refresh(entry.identity.repoId);
    const after = await entry.git.operationState();
    if (after.kind === 'idle') vscode.window.setStatusBarMessage(t('{0} aborted', kind), 3000);
    else void vscode.window.showWarningMessage(t('Abort did not finish; {0} is still in progress.', after.kind));
  }

  async skipOperation(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;

    const operation = await entry.git.operationState();
    if (operation.kind === 'merge') {
      void vscode.window.showInformationMessage(t('A merge cannot be skipped. Resolve the conflicts or abort the merge.'));
      return;
    }
    if (operation.kind === 'sequencer') {
      void vscode.window.showErrorMessage(
        t('A Git sequencer operation is in progress but its kind could not be determined. Use the Git CLI to skip it.'),
      );
      return;
    }
    if (operation.kind === 'idle') {
      void vscode.window.showInformationMessage(t('No Git operation in progress.'));
      return;
    }

    const kind = operation.kind;
    const confirmation = await vscode.window.showWarningMessage(
      t('Skip the current {0} step? The changes of the current commit will be dropped from this operation.', kind),
      { modal: true },
      t('Skip'),
    );
    if (confirmation !== t('Skip')) return;

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: t('Skipping {0} step…', kind) },
      async () => {
        try {
          await entry.git.skipOperation(kind);
        } catch (error) {
          // A non-zero exit can mean "next conflict" rather than failure.
          const after = await entry.git.operationState();
          if (after.kind !== 'idle') {
            void vscode.window.showWarningMessage(
              t('{0} stopped again ({1} conflict(s)). Resolve and continue, skip again, or abort.', kind, after.conflicts),
            );
          } else {
            this.fail(t('Cannot skip {0}', kind), error);
          }
          return;
        }
      },
    );

    await this.refresh.refresh(entry.identity.repoId);
    const after = await entry.git.operationState();
    if (after.kind === 'idle') vscode.window.setStatusBarMessage(t('{0} finished after skip', kind), 3000);
    else void vscode.window.showWarningMessage(t('{0} is still in progress ({1} conflict(s)).', kind, after.conflicts));
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(t('{0}: {1}', title, message));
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
