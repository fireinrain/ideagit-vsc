import type { RepositoryId } from '../domain/repository/repositoryId';

/**
 * Commands are invoked with a repository id (from a command argument) or with
 * the TreeItem itself (from a view/item context menu). Accept both.
 */
export function repositoryIdFromCommandArg(arg: unknown): RepositoryId | undefined {
  if (typeof arg === 'string') return arg as RepositoryId;
  if (arg && typeof arg === 'object' && 'repoId' in arg) {
    const value = (arg as { repoId: unknown }).repoId;
    if (typeof value === 'string') return value as RepositoryId;
  }
  return undefined;
}
