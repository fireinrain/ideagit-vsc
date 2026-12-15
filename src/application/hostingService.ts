import * as vscode from 'vscode';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry, RegisteredRepository } from './repositoryRegistry';
import type { Logger } from '../common/logger';
import { pickRepository } from './repositoryPicker';
import { parseRemoteUrl, remoteCommitUrl, type HostingInfo } from '../domain/hosting/hostingUrl';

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
    const info = await this.resolveHosting(entry);
    if (info) await vscode.env.openExternal(vscode.Uri.parse(info.baseUrl));
  }

  async openCommitPage(candidate?: RepositoryId, hash?: string): Promise<void> {
    const entry = await pickRepository(this.registry, candidate);
    if (!entry) return;
    if (!hash) {
      void vscode.window.showErrorMessage('No commit selected.');
      return;
    }
    const info = await this.resolveHosting(entry);
    if (info) await vscode.env.openExternal(vscode.Uri.parse(remoteCommitUrl(info, hash)));
  }

  private async resolveHosting(entry: RegisteredRepository): Promise<HostingInfo | undefined> {
    try {
      const remotes = await entry.git.remotes();
      if (remotes.length === 0) {
        void vscode.window.showErrorMessage('No remote configured for this repository.');
        return undefined;
      }
      const name = remotes.includes('origin') ? 'origin' : (remotes[0] as string);
      const url = await entry.git.remoteUrl(name);
      if (!url) {
        void vscode.window.showErrorMessage(`Cannot read the URL of remote '${name}'.`);
        return undefined;
      }
      const info = parseRemoteUrl(url);
      if (!info) {
        void vscode.window.showErrorMessage(`Cannot derive a web URL from remote '${name}'.`);
        return undefined;
      }
      return info;
    } catch (error) {
      this.logger.error('Resolve hosting failed', error);
      void vscode.window.showErrorMessage(
        `Cannot resolve the remote: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }
}
