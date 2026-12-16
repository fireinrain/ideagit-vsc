import { describe, expect, it } from 'vitest';
import { repositoryIdFromCommandArg } from '../../src/common/commandArgs';
import { makeRepositoryId } from '../../src/domain/repository/repositoryId';

const id = makeRepositoryId('/repo/.git', '/repo/.git');

describe('repositoryIdFromCommandArg', () => {
  it('accepts a plain id or a tree item with repoId', () => {
    expect(repositoryIdFromCommandArg(id)).toBe(id);
    expect(repositoryIdFromCommandArg({ repoId: id, label: 'repo' })).toBe(id);
  });

  it('rejects other values', () => {
    expect(repositoryIdFromCommandArg(undefined)).toBeUndefined();
    expect(repositoryIdFromCommandArg({})).toBeUndefined();
    expect(repositoryIdFromCommandArg({ repoId: 42 })).toBeUndefined();
    expect(repositoryIdFromCommandArg(42)).toBeUndefined();
  });
});
