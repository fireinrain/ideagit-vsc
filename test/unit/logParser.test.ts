import { describe, expect, it } from 'vitest';
import { LOG_FORMAT, parseLog } from '../../src/git/parsers/log';

const RS = '\x1e';
const NUL = '\x00';

function record(fields: string[]): string {
  return fields.join(NUL) + RS;
}

describe('parseLog', () => {
  it('parses multiple records including parents and decorations', () => {
    const input =
      record([
        'aaa111',
        'bbb222 ccc333',
        'Alice',
        'alice@example.com',
        '1700000000',
        '1700000100',
        'feat: merge things',
        'HEAD -> main, origin/main, tag: v1.0',
      ]) +
      '\n' +
      record(['bbb222', '', 'Bob', 'bob@example.com', '1690000000', '1690000001', 'fix: earlier', '']);

    const entries = parseLog(input);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      hash: 'aaa111',
      parents: ['bbb222', 'ccc333'],
      authorName: 'Alice',
      authorEmail: 'alice@example.com',
      authorDate: 1700000000 * 1000,
      commitDate: 1700000100 * 1000,
      message: 'feat: merge things',
      decorations: ['HEAD -> main', 'origin/main', 'tag: v1.0'],
    });
    expect(entries[1]).toMatchObject({ hash: 'bbb222', parents: [], decorations: [] });
  });

  it('exposes a NUL/RS based machine format', () => {
    expect(LOG_FORMAT).toContain('%x00');
    expect(LOG_FORMAT.endsWith('%x1e')).toBe(true);
  });

  it('rejects malformed records instead of silently dropping them', () => {
    expect(() => parseLog(`broken${NUL}record${RS}`)).toThrow(/Malformed git log record/);
  });

  it('returns no entries for empty output', () => {
    expect(parseLog('')).toEqual([]);
  });
});
