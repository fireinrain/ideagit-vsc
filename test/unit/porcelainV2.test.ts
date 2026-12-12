import { describe, expect, it } from 'vitest';
import { parsePorcelainV2 } from '../../src/git/parsers/porcelainV2';

const n = '\0';

describe('parsePorcelainV2', () => {
  it('parses branch headers and ordinary records', () => {
    const input =
      `# branch.oid 1111111111111111111111111111111111111111${n}` +
      `# branch.head main${n}` +
      `# branch.upstream origin/main${n}` +
      `# branch.ab +2 -1${n}` +
      `1 M. N... 100644 100644 100644 aaa aaa src/index.ts${n}` +
      `1 .M N... 100644 100644 100644 aaa aaa src/other.ts${n}` +
      `? new file with spaces.txt${n}` +
      `! ignored.log${n}`;

    const status = parsePorcelainV2(input);
    expect(status.branch).toEqual({
      oid: '1111111111111111111111111111111111111111',
      head: 'main',
      upstream: 'origin/main',
      ahead: 2,
      behind: 1,
    });
    expect(status.changes).toHaveLength(4);
    expect(status.changes[0]).toMatchObject({
      path: 'src/index.ts',
      indexStatus: 'modified',
      worktreeStatus: null,
    });
    expect(status.changes[1]).toMatchObject({
      path: 'src/other.ts',
      indexStatus: null,
      worktreeStatus: 'modified',
    });
    expect(status.changes[2]).toMatchObject({ path: 'new file with spaces.txt', untracked: true });
    expect(status.changes[3]).toMatchObject({ path: 'ignored.log', ignored: true });
  });

  it('parses rename records with their original path field', () => {
    const input =
      `2 R. N... 100644 100644 100644 aaa aaa R100 new/name.ts${n}` +
      `old/name.ts${n}` +
      `? after.ts${n}`;

    const status = parsePorcelainV2(input);
    expect(status.changes).toHaveLength(2);
    expect(status.changes[0]).toMatchObject({
      path: 'new/name.ts',
      originalPath: 'old/name.ts',
      indexStatus: 'renamed',
    });
    expect(status.changes[1]).toMatchObject({ path: 'after.ts', untracked: true });
  });

  it('parses unmerged records as conflicted', () => {
    const input = `u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.ts${n}`;
    const status = parsePorcelainV2(input);
    expect(status.changes).toHaveLength(1);
    expect(status.changes[0]).toMatchObject({
      path: 'conflict.ts',
      conflicted: true,
      indexStatus: 'conflicted',
      worktreeStatus: 'conflicted',
    });
  });

  it('keeps paths containing tabs, newlines and unicode intact', () => {
    const weird = 'dir/ spaced\tname\n\u00e9\u4e2d\u6587.txt';
    const status = parsePorcelainV2(`? ${weird}${n}`);
    expect(status.changes[0]?.path).toBe(weird);
  });

  it('handles an empty buffer', () => {
    const status = parsePorcelainV2(Buffer.alloc(0));
    expect(status.branch).toEqual({});
    expect(status.changes).toEqual([]);
  });
});
