import { describe, expect, it } from 'vitest';
import { parseWorktreeList } from '../../src/git/parsers/worktree';

describe('parseWorktreeList', () => {
  it('parses main, linked, detached and prunable entries', () => {
    const input = [
      'worktree /repo/main',
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/main',
      '',
      'worktree /repo/linked',
      'HEAD 2222222222222222222222222222222222222222',
      'detached',
      'locked reason here',
      '',
      'worktree /repo/gone',
      'HEAD 3333333333333333333333333333333333333333',
      'branch refs/heads/gone',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\n');

    const entries = parseWorktreeList(input);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      path: '/repo/main',
      branch: 'refs/heads/main',
      bare: false,
      detached: false,
      locked: false,
      prunable: false,
    });
    expect(entries[1]).toMatchObject({ path: '/repo/linked', detached: true, locked: true });
    expect(entries[2]).toMatchObject({ path: '/repo/gone', prunable: true });
  });

  it('returns an empty list for empty output', () => {
    expect(parseWorktreeList('')).toEqual([]);
  });
});
