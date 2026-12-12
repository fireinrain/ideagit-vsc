/**
 * Repository identity.
 *
 * A workspace folder path is NOT a repository identity: linked worktrees have
 * different roots but share a common Git directory, submodules are nested
 * repositories, and the same directory can be reached through symlinks.
 *
 * We use `${commonGitDir}:${gitDir}` (see research/02 §2). The value is opaque
 * to callers; only RepositoryRegistry may construct it.
 */
export type RepositoryId = string & { readonly __repositoryId: unique symbol };

export function makeRepositoryId(commonGitDir: string, gitDir: string): RepositoryId {
  return `${commonGitDir}:${gitDir}` as RepositoryId;
}

export function isRepositoryId(value: unknown): value is RepositoryId {
  return typeof value === 'string' && value.length > 0;
}
