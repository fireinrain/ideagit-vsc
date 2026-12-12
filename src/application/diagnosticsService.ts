import * as vscode from 'vscode';
import type { RepositoryRegistry } from './repositoryRegistry';
import type { RefreshCoordinator } from './refreshCoordinator';
import type { GitRunner } from '../git/gitRunner';
import type { Logger } from '../common/logger';
import { formatCommandRecord } from '../git/diagnostics';
import { headLabel } from '../domain/repository/headState';
import { operationLabel } from '../domain/operation/operationState';

/**
 * Sanitized diagnostics for troubleshooting: versions, repository layout,
 * HEAD/operation state and the recent Git command history (no stdin, env,
 * file contents, commit messages or remote credentials).
 */
export class DiagnosticsService {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly refresh: RefreshCoordinator,
    private readonly runner: GitRunner,
    private readonly logger: Logger,
    private readonly extensionVersion: string,
  ) {}

  async collect(): Promise<string> {
    // Refresh first so the reported state is current; those commands then
    // show up in the bounded history below.
    for (const entry of this.registry.all()) {
      await this.refresh.refresh(entry.identity.repoId);
    }

    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    const version = await this.runner.run({ args: ['--version'], cwd });

    const lines: string[] = [
      '# IdeaGit Diagnostics',
      '',
      `Generated: ${new Date().toISOString()}`,
      `VS Code: ${vscode.version}`,
      `Extension: ideagit-vscode ${this.extensionVersion}`,
      `Git executable: ${this.runner.gitExecutable}`,
      `Git version: ${version.exitCode === 0 ? version.stdout.toString('utf8').trim() : `<unavailable: exit ${version.exitCode}>`}`,
      '',
      `## Repositories (${this.registry.all().length})`,
    ];

    for (const entry of this.registry.all()) {
      const snapshot = this.refresh.getSnapshot(entry.identity.repoId);
      lines.push(
        '',
        `### ${entry.identity.rootPath}`,
        `- id: ${entry.identity.repoId}`,
        `- kind: ${entry.identity.kind}`,
        `- gitDir: ${entry.identity.gitDir}`,
        `- commonGitDir: ${entry.identity.commonGitDir}`,
        `- HEAD: ${snapshot && snapshot.head.kind !== 'unknown' ? headLabel(snapshot.head) : 'unknown'}`,
        `- operation: ${snapshot ? operationLabel(snapshot.operation) || 'idle' : 'unknown'}`,
      );
      if (snapshot) {
        lines.push(
          `- changes: ${snapshot.changes.index} staged, ${snapshot.changes.workingTree} unstaged, ${snapshot.changes.untracked} untracked, ${snapshot.changes.merge} conflicted`,
        );
      }
    }

    const history = this.runner.getHistory();
    lines.push('', `## Recent Git commands (${history.length})`, '');
    history.forEach((record, index) => lines.push(formatCommandRecord(record, index)));
    return lines.join('\n');
  }

  async show(): Promise<void> {
    try {
      const content = await this.collect();
      const document = await vscode.workspace.openTextDocument({ language: 'markdown', content });
      await vscode.window.showTextDocument(document, { preview: true });
    } catch (error) {
      this.fail(error);
    }
  }

  async exportToFile(): Promise<void> {
    try {
      const content = await this.collect();
      const uri = await vscode.window.showSaveDialog({
        filters: { Markdown: ['md'] },
        saveLabel: 'Export Diagnostics',
      });
      if (!uri) return;
      await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    this.logger.error('Diagnostics failed', error);
    void vscode.window.showErrorMessage(
      `Diagnostics failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
