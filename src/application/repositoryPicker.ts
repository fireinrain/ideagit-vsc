import * as vscode from 'vscode';
import { t } from '../common/i18n';
import * as path from 'node:path';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RepositoryRegistry, RegisteredRepository } from './repositoryRegistry';

/**
 * Resolves the repository a command should act on: explicit argument first,
 * then the only repository, then a QuickPick.
 */
export async function pickRepository(
  registry: RepositoryRegistry,
  candidate?: RepositoryId,
): Promise<RegisteredRepository | undefined> {
  if (candidate) return registry.get(candidate);
  const all = registry.all();
  if (all.length === 0) {
    void vscode.window.showErrorMessage(t('No Git repository found.'));
    return undefined;
  }
  if (all.length === 1) return all[0];
  const picked = await vscode.window.showQuickPick(
    all.map((entry) => ({
      label: path.basename(entry.identity.rootPath) || entry.identity.rootPath,
      description: entry.identity.rootPath,
      entry,
    })),
    { placeHolder: t('Select repository') },
  );
  return picked?.entry;
}
