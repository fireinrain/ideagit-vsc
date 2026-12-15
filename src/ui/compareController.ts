import * as vscode from 'vscode';
import { t } from '../common/i18n';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { RefreshCoordinator } from '../application/refreshCoordinator';
import type { Logger } from '../common/logger';
import type { RepositoryId } from '../domain/repository/repositoryId';
import { pickRepository } from '../application/repositoryPicker';
import { gitBlobUri } from './gitBlobContentProvider';
import { emptyDocumentUri } from './emptyContentProvider';

export interface CompareTarget {
  repoId: RepositoryId;
  ref?: string;
}

const BINARY_PROBE_BYTES = 8_000;

/**
 * Compares two arbitrary revisions (branch, tag, HEAD, ...):
 * resolve to hashes, list changed files, then open a per-file native diff.
 */
export class CompareController {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly logger: Logger,
  ) {}

  async compare(target?: CompareTarget): Promise<void> {
    const entry = target?.repoId
      ? this.registry.get(target.repoId)
      : await pickRepository(this.registry);
    if (!entry) return;
    const repoId = entry.identity.repoId;

    const snapshot = this.refresh.getSnapshot(repoId);
    const refs = [
      'HEAD',
      ...(snapshot ? snapshot.refs.map((ref) => ref.shortName).filter((name) => name.length > 0) : []),
    ];
    const uniqueRefs = [...new Set(refs)];

    const first = target?.ref ?? (await this.pickRef(uniqueRefs, t('First revision')));
    if (!first) return;
    const second = await this.pickRef(
      uniqueRefs.filter((ref) => ref !== first),
      t('Second revision'),
    );
    if (!second) return;

    let from: string;
    let to: string;
    try {
      from = await entry.git.resolveCommit(first);
      to = await entry.git.resolveCommit(second);
    } catch (error) {
      this.fail(t('Cannot resolve revisions'), error);
      return;
    }

    let files;
    try {
      files = await entry.git.changedFilesBetween(from, to);
    } catch (error) {
      this.fail(t('Cannot compare revisions'), error);
      return;
    }
    if (files.length === 0) {
      void vscode.window.showInformationMessage(t("'{0}' and '{1}' have no differences.", first, second));
      return;
    }

    const picked = await vscode.window.showQuickPick(
      files.map((file) => ({
        label: file.path,
        description: file.originalPath ? t('{0} from {1}', file.status, file.originalPath) : file.status,
        file,
      })),
      { placeHolder: t('{0} changed file(s): {1} ↔ {2}', files.length, first, second) },
    );
    if (!picked) return;

    const file = picked.file;
    const contentRef = file.status === 'D' ? from : to;
    const content = await entry.git.showFile(contentRef, file.path).catch(() => undefined);
    if (content && content.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
      void vscode.window.showWarningMessage(t('Binary file: text diff is not available.'));
      return;
    }

    const rootUri = vscode.Uri.file(entry.identity.rootPath);
    const leftPath = file.originalPath ?? file.path;
    const leftUri = file.status === 'A' ? emptyDocumentUri() : gitBlobUri(rootUri, repoId, from, leftPath);
    const rightUri = file.status === 'D' ? emptyDocumentUri() : gitBlobUri(rootUri, repoId, to, file.path);
    await vscode.commands.executeCommand(
      'vscode.diff',
      leftUri,
      rightUri,
      t('{0}{1} ({2} ↔ {3})', file.originalPath ? `${file.originalPath} → ` : '', file.path, first, second),
      { preview: true },
    );
  }

  private async pickRef(refs: string[], placeHolder: string): Promise<string | undefined> {
    return vscode.window.showQuickPick(refs, { placeHolder });
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    void vscode.window.showErrorMessage(t('{0}: {1}', title, error instanceof Error ? error.message : String(error)));
  }
}
