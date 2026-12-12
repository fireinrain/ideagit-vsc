import { describe, expect, it } from 'vitest';
import { CommitCheckRegistry, IndexCommitCheck, runCommitChecks } from '../../src/application/commitCheckRegistry';
import type { CommitCheckProvider } from '../../src/domain/commitChecks/commitCheck';
import type { ChangeGroups } from '../../src/domain/status/changeGroups';
import { makeRepositoryId } from '../../src/domain/repository/repositoryId';

const repoId = makeRepositoryId('/r/.git', '/r/.git');

function emptyGroups(): ChangeGroups {
  return { staged: [], unstaged: [], untracked: [], conflicted: [] };
}

function stagedGroups(): ChangeGroups {
  return { ...emptyGroups(), staged: [{ group: 'staged', path: 'a.ts', status: 'M' }] };
}

describe('IndexCommitCheck', () => {
  it('fails on an empty message, empty index and conflicts', () => {
    const results = new IndexCommitCheck().run({
      repoId,
      message: '   ',
      amend: false,
      groups: { ...emptyGroups(), conflicted: [{ group: 'conflicted', path: 'c.ts', status: 'U' }] },
    });
    expect(results.map((result) => result.severity)).toEqual(['failure', 'failure', 'failure']);
  });

  it('succeeds for a valid staged commit', () => {
    const results = new IndexCommitCheck().run({ repoId, message: 'feat: x', groups: stagedGroups(), amend: false });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ severity: 'success', providerId: 'ideagit.index' });
  });

  it('allows a message-only amend with an empty index', () => {
    const results = new IndexCommitCheck().run({ repoId, message: 'reword', groups: emptyGroups(), amend: true });
    expect(results).toEqual([expect.objectContaining({ severity: 'success' })]);
  });
});

describe('CommitCheckRegistry', () => {
  it('registers and removes providers and rejects duplicates', () => {
    const registry = new CommitCheckRegistry();
    const provider: CommitCheckProvider = { id: 'p', label: 'P', run: () => [] };
    const remove = registry.register(provider);
    expect(registry.all()).toHaveLength(1);
    expect(() => registry.register(provider)).toThrow(/already registered/);
    remove();
    expect(registry.all()).toHaveLength(0);
  });
});

describe('runCommitChecks', () => {
  it('runs enabled providers in order and aggregates results', async () => {
    const provider = (id: string, severity: 'success' | 'warning' | 'failure', enabled = true): CommitCheckProvider => ({
      id,
      label: id,
      isEnabled: () => enabled,
      run: () => [{ providerId: id, providerLabel: id, severity, title: id }],
    });
    const results = await runCommitChecks(
      [provider('a', 'success'), provider('b', 'warning', false), provider('c', 'failure')],
      { repoId, message: 'm', groups: stagedGroups(), amend: false },
    );
    expect(results.map((result) => result.providerId)).toEqual(['a', 'c']);
  });

  it('turns a throwing provider into a failure instead of breaking the flow', async () => {
    const throwing: CommitCheckProvider = {
      id: 'boom',
      label: 'Boom',
      run: () => {
        throw new Error('kaput');
      },
    };
    const results = await runCommitChecks([throwing], { repoId, message: 'm', groups: stagedGroups(), amend: false });
    expect(results[0]).toMatchObject({ providerId: 'boom', severity: 'failure' });
    expect(results[0]?.details).toContain('kaput');
  });
});
