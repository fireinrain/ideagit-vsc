import { describe, expect, it } from 'vitest';
import { classifyGitFailure } from '../../src/git/gitError';

describe('classifyGitFailure', () => {
  it('classifies merge conflicts', () => {
    const failure = classifyGitFailure(1, 'Auto-merging a.ts\nCONFLICT (content): Merge conflict in a.ts');
    expect(failure.category).toBe('conflict');
  });

  it('classifies dirty worktree refusals', () => {
    const failure = classifyGitFailure(
      1,
      'error: Your local changes to the following files would be overwritten by checkout:',
    );
    expect(failure.category).toBe('dirty-worktree');
  });

  it('classifies a non-repository', () => {
    expect(classifyGitFailure(128, 'fatal: not a git repository (or any of the parent directories): .git').category).toBe(
      'not-repository',
    );
  });

  it('classifies network and auth errors', () => {
    expect(classifyGitFailure(128, 'fatal: unable to access remote: Could not resolve host: example.com').category).toBe(
      'network',
    );
    expect(classifyGitFailure(128, 'fatal: Authentication failed for https://example.com/repo').category).toBe('auth');
  });

  it('classifies lock contention', () => {
    expect(
      classifyGitFailure(128, "fatal: Unable to create '/repo/.git/index.lock': File exists.").category,
    ).toBe('lock');
  });

  it('keeps a short summary and the raw stderr', () => {
    const failure = classifyGitFailure(1, '\n\nfatal: something bad happened\nmore detail');
    expect(failure.summary).toBe('fatal: something bad happened');
    expect(failure.stderr).toContain('more detail');
  });
});
