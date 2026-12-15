import { describe, expect, it } from 'vitest';
import { capabilitiesFor, parseGitVersion } from '../../src/git/capabilities';

describe('parseGitVersion', () => {
  it('parses common version strings', () => {
    expect(parseGitVersion('git version 2.45.2')).toMatchObject({ major: 2, minor: 45, patch: 2 });
    expect(parseGitVersion('git version 2.39.0.windows.1')).toMatchObject({ major: 2, minor: 39, patch: 0 });
    expect(parseGitVersion('git version 2.23')).toMatchObject({ major: 2, minor: 23, patch: 0 });
  });

  it('rejects unrelated output', () => {
    expect(parseGitVersion('')).toBeUndefined();
    expect(parseGitVersion('fatal: git not found')).toBeUndefined();
  });
});

describe('capabilitiesFor', () => {
  it('enables features on modern Git', () => {
    const capabilities = capabilitiesFor(parseGitVersion('git version 2.45.2'));
    expect(capabilities).toMatchObject({
      restoreStaged: true,
      worktree: true,
      pullNoAutostash: true,
      stashPathspec: true,
    });
  });

  it('gates features by version', () => {
    const old = capabilitiesFor(parseGitVersion('git version 2.12.0'));
    expect(old).toMatchObject({
      restoreStaged: false,
      worktree: true,
      pullNoAutostash: false,
      stashPathspec: false,
    });
    const boundary = capabilitiesFor(parseGitVersion('git version 2.23.0'));
    expect(boundary.restoreStaged).toBe(true);
    expect(boundary.pullNoAutostash).toBe(false);
  });

  it('keeps features enabled when the version is unknown', () => {
    expect(capabilitiesFor(undefined)).toMatchObject({
      restoreStaged: true,
      worktree: true,
      pullNoAutostash: true,
      stashPathspec: true,
    });
    expect(capabilitiesFor(undefined)).not.toHaveProperty('version');
  });
});
