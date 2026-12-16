import * as vscode from 'vscode';
import { t } from '../common/i18n';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry, RegisteredRepository } from './repositoryRegistry';
import type { Logger } from '../common/logger';
import { pickRepository } from './repositoryPicker';
import { parseRemoteUrl, remoteCommitUrl, remoteFileUrl, remotePullRequestUrl, type HostingInfo } from '../domain/hosting/hostingUrl';

/**
 * Opens repository/commit pages on the hosting platform derived from the
 * remote URL. Needs no account or API token; credentials in the remote URL are
 * discarded by the parser.
 */
export class HostingService {
  constructor(
    private readonly registry: RepositoryRegistry,
    private readonly logger: Logger,
  ) {}

  async openRepositoryPage(candidate?: RepositoryId): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;
    const hosting = await this.resolveHosting(entry);
    if (hosting) await vscode.env.openExternal(vscode.Uri.parse(hosting.info.baseUrl));
  }

  async openCommitPage(candidate?: RepositoryId, hash?: string): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;
    if (!hash) {
      void vscode.window.showErrorMessage(t('No commit selected.'));
      return;
    }
    const hosting = await this.resolveHosting(entry);
    if (hosting) await vscode.env.openExternal(vscode.Uri.parse(remoteCommitUrl(hosting.info, hash)));
  }

  /** Opens the "create pull/merge request" page for a branch (default: HEAD). */
  async openPullRequestPage(candidate?: RepositoryId, sourceBranch?: string): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;
    const status = await entry.git.status();
    const branch = sourceBranch ?? status.branch.head;
    if (!branch || branch === '(detached)') {
      void vscode.window.showErrorMessage(t('Cannot open a pull request from a detached HEAD.'));
      return;
    }
    const hosting = await this.resolveHosting(entry);
    if (!hosting) return;
    const target = (await entry.git.remoteDefaultBranch(hosting.remote)) ?? 'main';
    const url = remotePullRequestUrl(hosting.info, branch, target);
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  /** Opens a file at a revision on the hosting platform. */
  async openFilePage(candidate?: RepositoryId, ref?: string, filePath?: string): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;
    if (!ref || !filePath) {
      void vscode.window.showErrorMessage(t('No file selected.'));
      return;
    }
    const hosting = await this.resolveHosting(entry);
    if (!hosting) return;
    await vscode.env.openExternal(vscode.Uri.parse(remoteFileUrl(hosting.info, ref, filePath)));
  }

  private async resolveHosting(
    entry: RegisteredRepository,
  ): Promise<{ remote: string; info: HostingInfo } | undefined> {
    try {
      const remotes = await entry.git.remotes();
      if (remotes.length === 0) {
        void vscode.window.showErrorMessage(t('No remote configured for this repository.'));
        return undefined;
      }
      const name = remotes.includes('origin') ? 'origin' : (remotes[0] as string);
      const url = await entry.git.remoteUrl(name);
      if (!url) {
        void vscode.window.showErrorMessage(t("Cannot read the URL of remote '{0}'.", name));
        return undefined;
      }
      const info = parseRemoteUrl(url);
      if (!info) {
        void vscode.window.showErrorMessage(t("Cannot derive a web URL from remote '{0}'.", name));
        return undefined;
      }
      return { remote: name, info };
    } catch (error) {
      this.logger.error('Resolve hosting failed', error);
      void vscode.window.showErrorMessage(
        t('Cannot resolve the remote: {0}', error instanceof Error ? error.message : String(error)),
      );
      return undefined;
    }
  }
}
