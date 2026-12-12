import * as path from 'node:path';

/**
 * Returns true when `candidate` is the repository root or inside it.
 * Used before touching any path supplied by the webview.
 */
export function isPathInside(rootPath: string, candidate: string): boolean {
  const root = path.resolve(rootPath);
  const target = path.resolve(candidate);
  const relative = path.relative(root, target);
  if (relative === '') return true;
  if (relative.startsWith(`..${path.sep}`) || relative === '..') return false;
  return !path.isAbsolute(relative);
}

/** Normalizes an absolute path to a POSIX-style path relative to the root. */
export function toRepoRelativePath(rootPath: string, absolutePath: string): string {
  const relative = path.relative(path.resolve(rootPath), path.resolve(absolutePath));
  return relative.split(path.sep).join('/');
}
