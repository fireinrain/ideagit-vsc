import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { ShelfStore, shelfPatchFileName, shelfRepoKey, shelfTitleFromFileName } from '../../src/persistence/shelfStore';

const dirs: string[] = [];

function makeStore(): ShelfStore {
  const dir = mkdtempSync(path.join(tmpdir(), 'ideagit-shelf-'));
  dirs.push(dir);
  return new ShelfStore(dir);
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe('ShelfStore', () => {
  it('creates, lists, reads and deletes shelves', async () => {
    const store = makeStore();
    await store.create({
      title: 'A',
      repoId: 'repo:/one',
      repositoryRoot: '/one',
      baseCommit: 'abc123',
      includedPaths: ['a.ts'],
      patch: 'diff --git a/a.ts b/a.ts\n',
      hasBinary: false,
    });
    await store.create({
      title: 'B',
      repoId: 'repo:/one',
      repositoryRoot: '/one',
      baseCommit: 'def456',
      branch: 'main',
      includedPaths: ['b.ts'],
      patch: 'diff --git a/b.ts b/b.ts\n',
      hasBinary: true,
    });

    const list = await store.list();
    expect(list).toHaveLength(2);
    expect(new Set(list.map((shelf) => shelf.title))).toEqual(new Set(['A', 'B']));
    const shelfB = list.find((shelf) => shelf.title === 'B');
    expect(shelfB?.branch).toBe('main');
    expect(shelfB?.hasBinary).toBe(true);
    expect(await store.readPatch(shelfB!)).toContain('b.ts');

    await store.delete(shelfB!);
    expect(await store.list()).toHaveLength(1);
  });

  it('isolates repositories by hashed directory and skips malformed metadata', async () => {
    const store = makeStore();
    const root = dirs[0] as string;
    await store.create({
      title: 'one',
      repoId: 'repo:/one',
      repositoryRoot: '/one',
      baseCommit: 'a',
      includedPaths: ['a.ts'],
      patch: 'p',
      hasBinary: false,
    });
    await store.create({
      title: 'two',
      repoId: 'repo:/two',
      repositoryRoot: '/two',
      baseCommit: 'b',
      includedPaths: ['b.ts'],
      patch: 'p',
      hasBinary: false,
    });

    expect(await store.list('repo:/one')).toHaveLength(1);
    expect((await store.list('repo:/two'))[0]?.title).toBe('two');

    const corruptDir = path.join(root, 'shelves', shelfRepoKey('repo:/one'), 'corrupt');
    mkdirSync(corruptDir, { recursive: true });
    writeFileSync(path.join(corruptDir, 'metadata.json'), 'not json');
    expect(await store.list('repo:/one')).toHaveLength(1);
  });

  it('produces stable, filesystem-safe repository keys', () => {
    const key = shelfRepoKey('/path/a:/path/b');
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(shelfRepoKey('/path/a:/path/b')).toBe(key);
    expect(shelfRepoKey('/path/a:/path/c')).not.toBe(key);
  });

  it('builds safe patch file names', () => {
    const timestamp = Date.UTC(2026, 11, 12, 10, 30, 0);
    expect(shelfPatchFileName('My Shelf / fix: things', timestamp)).toBe(
      'My-Shelf-fix-things-2026-12-12T10-30-00-000Z.patch',
    );
    expect(shelfPatchFileName('///', timestamp)).toBe('shelf-2026-12-12T10-30-00-000Z.patch');
    expect(shelfPatchFileName('x'.repeat(200), timestamp).length).toBeLessThan(110);
  });

  it('derives a shelf title from an imported file name', () => {
    expect(shelfTitleFromFileName('/tmp/my-fix.patch')).toBe('my-fix');
    expect(shelfTitleFromFileName('C:\\patches\\feature.diff')).toBe('feature');
    expect(shelfTitleFromFileName('no-extension')).toBe('no-extension');
    expect(shelfTitleFromFileName('.patch')).toBe('Imported shelf');
  });
});
