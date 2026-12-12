import { describe, expect, it } from 'vitest';
import { groupChanges } from '../../src/domain/status/changeGroups';
import type { FileChange } from '../../src/domain/status/fileChange';

function change(partial: Partial<FileChange> & { path: string }): FileChange {
  return {
    indexStatus: null,
    worktreeStatus: null,
    untracked: false,
    ignored: false,
    conflicted: false,
    ...partial,
  };
}

describe('groupChanges', () => {
  it('splits staged, unstaged, untracked and conflicted entries', () => {
    const groups = groupChanges([
      change({ path: 'staged.ts', indexStatus: 'modified' }),
      change({ path: 'unstaged.ts', worktreeStatus: 'modified' }),
      change({ path: 'both.ts', indexStatus: 'added', worktreeStatus: 'modified' }),
      change({ path: 'new file.ts', untracked: true, worktreeStatus: 'untracked' }),
      change({ path: 'conflict.ts', conflicted: true, indexStatus: 'conflicted', worktreeStatus: 'conflicted' }),
      change({ path: 'ignored.log', ignored: true, worktreeStatus: 'ignored' }),
    ]);

    expect(groups.staged.map((item) => `${item.status}:${item.path}`)).toEqual(['A:both.ts', 'M:staged.ts']);
    expect(groups.unstaged.map((item) => `${item.status}:${item.path}`)).toEqual(['M:both.ts', 'M:unstaged.ts']);
    expect(groups.untracked.map((item) => `${item.status}:${item.path}`)).toEqual(['?:new file.ts']);
    expect(groups.conflicted.map((item) => `${item.status}:${item.path}`)).toEqual(['U:conflict.ts']);
    expect(groups.staged.some((item) => item.path === 'conflict.ts')).toBe(false);
    expect(groups.unstaged.some((item) => item.path === 'ignored.log')).toBe(false);
  });

  it('keeps rename metadata', () => {
    const groups = groupChanges([
      change({ path: 'new.ts', originalPath: 'old.ts', indexStatus: 'renamed' }),
      change({ path: 'moved.ts', originalPath: 'from.ts', worktreeStatus: 'renamed' }),
    ]);
    expect(groups.staged[0]).toMatchObject({ path: 'new.ts', originalPath: 'old.ts', status: 'R' });
    expect(groups.unstaged[0]).toMatchObject({ path: 'moved.ts', originalPath: 'from.ts', status: 'R' });
  });

  it('returns empty groups for no changes', () => {
    expect(groupChanges([])).toEqual({ staged: [], unstaged: [], untracked: [], conflicted: [] });
  });
});
