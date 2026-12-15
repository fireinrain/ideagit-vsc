import * as vscode from 'vscode';
import { t } from '../common/i18n';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import type { Logger } from '../common/logger';
import { toRepoRelativePath } from '../common/pathSafety';
import type { RepositoryId } from '../domain/repository/repositoryId';
import { gitBlobUri } from './gitBlobContentProvider';
import { emptyDocumentUri } from './emptyContentProvider';

interface FileTarget {
  repoId: RepositoryId;
  path: string;
  uri: vscode.Uri;
}

/**
 * File History and Blame for a file URI (Explorer / editor context menu) or
 * the active editor. History follows renames; selecting a revision opens a
 * native diff against the working tree.
 */
export class FileHistoryController {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly logger: Logger,
  ) {}

  async showHistory(uri?: vscode.Uri): Promise<void> {
    const target = await this.resolveTarget(uri);
    if (!target) return;
    const entry = this.registry.get(target.repoId);
    if (!entry) return;

    let history;
    try {
      history = await entry.git.fileHistory(target.path, 200);
    } catch (error) {
      this.fail(t('Cannot read file history'), error);
      return;
    }
    if (history.length === 0) {
      void vscode.window.showInformationMessage(t('No history for this file.'));
      return;
    }

    const picked = await vscode.window.showQuickPick(
      history.map((item) => ({
        label: `${item.hash.slice(0, 8)} ${item.message.split('\n')[0] ?? ''}`,
        description: `${new Date(item.authorDate).toLocaleDateString()} · ${item.authorName}`,
        item,
      })),
      { placeHolder: t('History of {0}', target.path), matchOnDescription: true },
    );
    if (!picked) return;

    const rootUri = vscode.Uri.file(entry.identity.rootPath);
    const leftUri = gitBlobUri(rootUri, target.repoId, picked.item.hash, target.path);
    const workingExists = await exists(target.uri);
    const rightUri = workingExists ? target.uri : emptyDocumentUri();
    await vscode.commands.executeCommand(
      'vscode.diff',
      leftUri,
      rightUri,
      t('{0} ({1} ↔ working tree)', target.path, picked.item.hash.slice(0, 8)),
      { preview: true },
    );
  }

  async showBlame(uri?: vscode.Uri): Promise<void> {
    const target = await this.resolveTarget(uri);
    if (!target) return;
    const entry = this.registry.get(target.repoId);
    if (!entry) return;

    let blamed;
    try {
      blamed = await entry.git.blame(target.path);
    } catch (error) {
      this.fail(t('Cannot read blame'), error);
      return;
    }
    if (blamed.length === 0) {
      void vscode.window.showInformationMessage(t('No blame information for this file.'));
      return;
    }

    const rows = blamed.map((line) =>
      [
        line.commit.slice(0, 8),
        (line.author || '?').slice(0, 20).padEnd(20),
        line.authorTime ? new Date(line.authorTime).toLocaleDateString() : '          ',
        String(line.lineNumber).padStart(5),
        line.content,
      ].join(' '),
    );
    const header = [
      target.path,
      `${t('commit').padEnd(8)} ${t('author').padEnd(20)} ${t('date').padEnd(10)} ${t('line').padStart(5)} ${t('content')}`,
      '',
    ].join('\n');
    const document = await vscode.workspace.openTextDocument({
      language: 'text',
      content: header + rows.join('\n'),
    });
    await vscode.window.showTextDocument(document, { preview: true });
  }

  private async resolveTarget(uri?: vscode.Uri): Promise<FileTarget | undefined> {
    const candidate = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (!candidate || candidate.scheme !== 'file') {
      void vscode.window.showInformationMessage(t('Open a file first.'));
      return undefined;
    }
    const entry = this.registry.findForPath(candidate.fsPath);
    if (!entry) {
      void vscode.window.showErrorMessage(t('This file is not inside a Git repository.'));
      return undefined;
    }
    return {
      repoId: entry.identity.repoId,
      path: toRepoRelativePath(entry.identity.rootPath, candidate.fsPath),
      uri: candidate,
    };
  }

  private fail(title: string, error: unknown): void {
    this.logger.error(title, error);
    void vscode.window.showErrorMessage(t('{0}: {1}', title, error instanceof Error ? error.message : String(error)));
  }
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}
