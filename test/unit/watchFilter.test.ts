import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { shouldIgnoreGitPath } from '../../src/git/watchFilter';

const GIT_DIR = path.resolve('/repo/.git');

describe('shouldIgnoreGitPath', () => {
  it('ignores lock files and internal object/log data', () => {
    for (const relative of [
      'index.lock',
      'objects/ab/cdef',
      'logs/HEAD',
      'hooks/pre-commit',
      'lfs/objects/x',
      'modules/sub/HEAD',
      'rr-cache/abc',
      'worktrees/wt1/logs/HEAD',
      'fsmonitor--daemon.ipc',
    ]) {
      expect(shouldIgnoreGitPath(GIT_DIR, path.join(GIT_DIR, relative)), relative).toBe(true);
    }
  });

  it('keeps state that users can observe', () => {
    for (const relative of [
      'HEAD',
      'index',
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'packed-refs',
      'config',
      'refs/heads/main',
      'worktrees/wt1/HEAD',
      'worktrees/wt1/locked',
      'rebase-merge/git-rebase-todo',
      'rebase-apply/next',
      'sequencer/todo',
    ]) {
      expect(shouldIgnoreGitPath(GIT_DIR, path.join(GIT_DIR, relative)), relative).toBe(false);
    }
  });

  it('does not ignore paths outside the Git directory', () => {
    expect(shouldIgnoreGitPath(GIT_DIR, path.resolve('/repo/src/objects/file.ts'))).toBe(false);
  });
});
