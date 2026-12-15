import { describe, expect, it } from 'vitest';
import { parseCommitWebviewMessage, PROTOCOL_VERSION } from '../../src/protocol/messages';

const base = { v: PROTOCOL_VERSION, requestId: 'r1' };

describe('parseCommitWebviewMessage', () => {
  it('accepts ready, refresh and repo selection', () => {
    expect(parseCommitWebviewMessage({ ...base, type: 'ready', payload: {} })).toMatchObject({ type: 'ready' });
    expect(parseCommitWebviewMessage({ ...base, type: 'refresh', payload: {} })).toMatchObject({ type: 'refresh' });
    expect(
      parseCommitWebviewMessage({ ...base, type: 'repo.select', payload: { repoId: 'repo-1' } }),
    ).toMatchObject({ payload: { repoId: 'repo-1' } });
  });

  it('accepts file selection with a known group', () => {
    expect(
      parseCommitWebviewMessage({ ...base, type: 'file.select', payload: { path: 'src/a.ts', group: 'staged' } }),
    ).toMatchObject({ type: 'file.select', payload: { path: 'src/a.ts', group: 'staged' } });
  });

  it('accepts stage/unstage/merge/resolve requests', () => {    expect(
      parseCommitWebviewMessage({ ...base, type: 'file.stage', payload: { path: 'src/a.ts', group: 'unstaged' } }),
    ).toMatchObject({ type: 'file.stage', payload: { path: 'src/a.ts', group: 'unstaged' } });
    expect(
      parseCommitWebviewMessage({ ...base, type: 'file.unstage', payload: { path: 'src/a.ts', group: 'staged' } }),
    ).toMatchObject({ type: 'file.unstage', payload: { path: 'src/a.ts', group: 'staged' } });
    expect(
      parseCommitWebviewMessage({ ...base, type: 'file.discard', payload: { path: 'src/a.ts', group: 'unstaged' } }),
    ).toMatchObject({ type: 'file.discard', payload: { path: 'src/a.ts', group: 'unstaged' } });
    expect(
      parseCommitWebviewMessage({ ...base, type: 'file.merge', payload: { path: 'src/a.ts', group: 'conflicted' } }),
    ).toMatchObject({ type: 'file.merge', payload: { path: 'src/a.ts', group: 'conflicted' } });
    expect(
      parseCommitWebviewMessage({ ...base, type: 'file.resolve', payload: { path: 'src/a.ts', group: 'conflicted' } }),
    ).toMatchObject({ type: 'file.resolve', payload: { path: 'src/a.ts', group: 'conflicted' } });
  });

  it('validates hunk.apply indices', () => {    expect(
      parseCommitWebviewMessage({
        ...base,
        type: 'hunk.apply',
        payload: { path: 'src/a.ts', group: 'unstaged', hunkIndex: 1 },
      }),
    ).toMatchObject({ payload: { hunkIndex: 1 } });
    for (const hunkIndex of [-1, 1.5, '0', 200_000]) {
      expect(
        parseCommitWebviewMessage({
          ...base,
          type: 'hunk.apply',
          payload: { path: 'src/a.ts', group: 'unstaged', hunkIndex },
        }),
      ).toBeUndefined();
    }
    expect(
      parseCommitWebviewMessage({
        ...base,
        type: 'hunk.apply',
        payload: { path: 'src/a.ts', group: 'ignored', hunkIndex: 0 },
      }),
    ).toBeUndefined();
  });

  it('accepts takeSide only for known sides', () => {
    for (const side of ['ours', 'theirs', 'ask']) {
      expect(
        parseCommitWebviewMessage({
          ...base,
          type: 'file.takeSide',
          payload: { path: 'src/a.ts', group: 'conflicted', side },
        }),
      ).toMatchObject({ payload: { side } });
    }
    expect(
      parseCommitWebviewMessage({
        ...base,
        type: 'file.takeSide',
        payload: { path: 'src/a.ts', group: 'conflicted', side: 'both' },
      }),
    ).toBeUndefined();
  });

  it('accepts non-empty commit messages and rejects empty or NUL ones', () => {
    expect(
      parseCommitWebviewMessage({ ...base, type: 'commit.execute', payload: { message: 'feat: add thing' } }),
    ).toMatchObject({ payload: { message: 'feat: add thing' } });
    expect(parseCommitWebviewMessage({ ...base, type: 'commit.execute', payload: { message: '   ' } })).toBeUndefined();
    expect(
      parseCommitWebviewMessage({ ...base, type: 'commit.execute', payload: { message: 'a\0b' } }),
    ).toBeUndefined();
  });

  it('carries amend/signoff/push flags only when true, and accepts amend.prepare', () => {
    expect(
      parseCommitWebviewMessage({
        ...base,
        type: 'commit.execute',
        payload: { message: 'x', amend: true, signoff: true, push: true },
      }),
    ).toMatchObject({ payload: { message: 'x', amend: true, signoff: true, push: true } });
    expect(
      parseCommitWebviewMessage({ ...base, type: 'commit.execute', payload: { message: 'x', amend: 'yes' } }),
    ).toEqual(expect.objectContaining({ payload: { message: 'x' } }));
    expect(parseCommitWebviewMessage({ ...base, type: 'amend.prepare', payload: {} })).toMatchObject({
      type: 'amend.prepare',
    });
  });

  it('carries a changelist scope id when present', () => {    expect(
      parseCommitWebviewMessage({
        ...base,
        type: 'commit.execute',
        payload: { message: 'x', changelistId: 'cl-1' },
      }),
    ).toMatchObject({ payload: { message: 'x', changelistId: 'cl-1' } });
    expect(
      parseCommitWebviewMessage({
        ...base,
        type: 'commit.execute',
        payload: { message: 'x', changelistId: 'a\0b' },
      }),
    ).toEqual(expect.objectContaining({ payload: { message: 'x' } }));
  });

  it('carries sign and a valid author override only', () => {
    expect(
      parseCommitWebviewMessage({
        ...base,
        type: 'commit.execute',
        payload: { message: 'x', sign: true, author: 'Other Person <other@example.com>' },
      }),
    ).toMatchObject({ payload: { sign: true, author: 'Other Person <other@example.com>' } });
    expect(
      parseCommitWebviewMessage({
        ...base,
        type: 'commit.execute',
        payload: { message: 'x', author: 'not an author' },
      }),
    ).toEqual(expect.objectContaining({ payload: { message: 'x' } }));
  });

  it('rejects unknown groups and paths with NUL', () => {
    expect(
      parseCommitWebviewMessage({ ...base, type: 'file.select', payload: { path: 'src/a.ts', group: 'index' } }),
    ).toBeUndefined();
    expect(
      parseCommitWebviewMessage({ ...base, type: 'diff.open', payload: { path: 'a\0b', group: 'unstaged' } }),
    ).toBeUndefined();
  });

  it('rejects unknown message types and versions', () => {
    expect(
      parseCommitWebviewMessage({ ...base, type: 'git.exec', payload: { args: ['reset', '--hard'] } }),
    ).toBeUndefined();
    expect(parseCommitWebviewMessage({ ...base, v: 2, type: 'ready', payload: {} })).toBeUndefined();
  });

  it('validates layout.save payloads', () => {
    expect(
      parseCommitWebviewMessage({ ...base, type: 'layout.save', payload: { panes: { changesHeight: 300 } } }),
    ).toMatchObject({ payload: { panes: { changesHeight: 300 } } });
    expect(parseCommitWebviewMessage({ ...base, type: 'layout.save', payload: { panes: { changesHeight: 'x' } } })).toBeUndefined();
  });
});
