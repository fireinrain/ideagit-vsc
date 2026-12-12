import { describe, expect, it } from 'vitest';
import { parseBlame } from '../../src/git/parsers/blame';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

describe('parseBlame', () => {
  it('parses porcelain output, reusing per-commit metadata', () => {
    const input = [
      `${SHA_A} 1 1 2`,
      'author Alice',
      'author-mail <alice@example.com>',
      'author-time 1700000000',
      'author-tz +0800',
      'summary first commit',
      'filename a.txt',
      '\tline one',
      `${SHA_A} 2 2`,
      '\tline two',
      `${SHA_B} 1 3 1`,
      'author Bob',
      'author-mail <bob@example.com>',
      'author-time 1710000000',
      'summary second commit',
      'filename a.txt',
      '\tline three',
    ].join('\n');

    const lines = parseBlame(input);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({
      lineNumber: 1,
      content: 'line one',
      commit: SHA_A,
      author: 'Alice',
      authorEmail: 'alice@example.com',
      authorTime: 1700000000 * 1000,
      summary: 'first commit',
    });
    // Metadata was emitted once for SHA_A but applies to its second line too.
    expect(lines[1]).toMatchObject({ lineNumber: 2, content: 'line two', commit: SHA_A, author: 'Alice' });
    expect(lines[2]).toMatchObject({ lineNumber: 3, content: 'line three', commit: SHA_B, author: 'Bob' });
  });

  it('ignores boundary markers and returns an empty list for empty input', () => {
    const input = [`${SHA_A} 1 1 1`, 'boundary', 'author Alice', '\tcontent'].join('\n');
    expect(parseBlame(input)).toHaveLength(1);
    expect(parseBlame('')).toEqual([]);
  });
});
