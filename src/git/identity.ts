import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import type { GitRunner } from './gitRunner';

export interface ResolvedIdentity {
  rootPath: string;
  gitDir: string;
  commonGitDir: string;
}

export type GitRepositoryKind = 'main' | 'linked-worktree' | 'submodule';

/**
 * Distinguishes a main repository, a linked worktree (shared common dir,
 * separate git dir under <common>/worktrees) and a submodule (nested repository
 * whose superproject working tree is reported by Git).
 */
export async function detectRepositoryKind(
  runner: GitRunner,
  identity: ResolvedIdentity,
): Promise<GitRepositoryKind> {
  const superproject = await runner.run({
    args: ['rev-parse', '--show-superproject-working-tree'],
    cwd: identity.rootPath,
  });
  if (superproject.exitCode === 0 && superproject.stdout.toString('utf8').trim().length > 0) {
    return 'submodule';
  }
  const worktreesPrefix = path.join(identity.commonGitDir, 'worktrees') + path.sep;
  if (identity.gitDir !== identity.commonGitDir && identity.gitDir.startsWith(worktreesPrefix)) {
    return 'linked-worktree';
  }
  return 'main';
}

/**
 * Resolves the real repository layout. `.git` is not assumed to be a
 * directory: worktrees and submodules use a `.git` file pointing elsewhere.
 * We ask Git instead of reading `.git` internals ourselves.
 */
export async function resolveRepositoryIdentity(runner: GitRunner, rootPath: string): Promise<ResolvedIdentity> {
  const result = await runner.run({
    args: ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'],
    cwd: rootPath,
  });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString('utf8');
    throw new Error(`Not a Git repository: ${rootPath}${stderr ? ` (${stderr.trim()})` : ''}`);
  }
  const lines = result.stdout
    .toString('utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 3) {
    throw new Error(`Unexpected rev-parse output for ${rootPath}`);
  }
  const [toplevel, absoluteGitDir, commonGitDirRaw] = lines as [string, string, string];
  const commonGitDir = path.isAbsolute(commonGitDirRaw) ? commonGitDirRaw : path.resolve(rootPath, commonGitDirRaw);
  return {
    rootPath: canonicalizePath(toplevel),
    gitDir: canonicalizePath(absoluteGitDir),
    commonGitDir: canonicalizePath(commonGitDir),
  };
}

/**
 * Canonicalizes a filesystem path without changing its case (macOS can be
 * case-sensitive or insensitive; lowercasing would merge distinct repos on a
 * case-sensitive volume). Symlinks are resolved when the path exists.
 */
export function canonicalizePath(input: string): string {
  const resolved = path.resolve(input);
  try {
    return realpathSync.native(resolved);
  } catch {
    return path.normalize(resolved);
  }
}
