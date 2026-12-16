import { describe, expect, it } from 'vitest';
import { repositoryNameFromUrl } from '../../src/domain/repository/repositoryName';

describe('repositoryNameFromUrl', () => {
  it('derives the folder name from common remote URLs', () => {
    expect(repositoryNameFromUrl('https://github.com/owner/repo.git')).toBe('repo');
    expect(repositoryNameFromUrl('git@github.com:owner/repo.git')).toBe('repo');
    expect(repositoryNameFromUrl('ssh://git@host:2222/team/repo')).toBe('repo');
    expect(repositoryNameFromUrl('https://github.com/owner/repo/')).toBe('repo');
    expect(repositoryNameFromUrl('/Users/me/code/repo.git')).toBe('repo');
  });

  it('returns an empty string when nothing can be derived', () => {
    expect(repositoryNameFromUrl('')).toBe('');
    expect(repositoryNameFromUrl('.git')).toBe('');
  });
});
