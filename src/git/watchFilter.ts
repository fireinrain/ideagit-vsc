import * as path from 'node:path';

/**
 * Paths inside a Git directory that do not represent user-visible state and
 * are written by almost every Git command. Watching them causes a feedback
 * loop: our own refresh commands mutate these files, the watcher fires, and
 * the repository is refreshed again.
 *
 * Mirrors the allowlist approach of mature Git extensions: only refs, HEAD,
 * index, config and operation metadata matter.
 */
const IGNORED_PREFIXES = ['objects/', 'logs/', 'hooks/', 'lfs/', 'modules/', 'rr-cache/'];

export function shouldIgnoreGitPath(gitDir: string, fsPath: string): boolean {
  const relative = path.relative(gitDir, fsPath).split(path.sep).join('/');
  if (!relative || relative.startsWith('..')) return false;
  if (relative.endsWith('.lock')) return true;
  if (IGNORED_PREFIXES.some((prefix) => relative.startsWith(prefix))) return true;
  if (/^worktrees\/[^/]+\/logs\//.test(relative)) return true;
  if (relative.startsWith('fsmonitor--daemon')) return true;
  return false;
}
