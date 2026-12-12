import { describe, expect, it } from 'vitest';
import { parseForEachRef } from '../../src/git/parsers/forEachRef';

const NUL = '\0';

describe('parseForEachRef', () => {
  it('parses refs, upstream and HEAD marker', () => {
    const input = [
      ['refs/heads/main', 'aaa', '', '*', 'main'].join(NUL),
      ['refs/heads/feature/x', 'bbb', 'origin/feature/x', ' ', 'feature/x'].join(NUL),
      ['refs/remotes/origin/main', 'ccc', '', ' ', 'origin/main'].join(NUL),
      ['refs/tags/v1.0', 'ddd', '', ' ', 'v1.0'].join(NUL),
      '',
    ].join('\n');

    const refs = parseForEachRef(input);
    expect(refs).toHaveLength(4);
    expect(refs[0]).toEqual({
      name: 'refs/heads/main',
      shortName: 'main',
      objectId: 'aaa',
      isHead: true,
    });
    expect(refs[1]).toEqual({
      name: 'refs/heads/feature/x',
      shortName: 'feature/x',
      objectId: 'bbb',
      upstream: 'origin/feature/x',
      isHead: false,
    });
    expect(refs[3]?.name).toBe('refs/tags/v1.0');
  });

  it('skips incomplete lines', () => {
    expect(parseForEachRef(`refs/heads/main${NUL}aaa\n`)).toEqual([]);
  });
});
