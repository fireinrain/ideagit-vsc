import { describe, expect, it } from 'vitest';
import { isValidStashSelector, parseStashList, stashIndex } from '../../src/git/parsers/stashList';

const RS = '\x1e';
const NUL = '\x00';

describe('parseStashList', () => {
  it('parses multiple records including multi-line messages', () => {
    const input =
      ['stash@{0}', 'WIP on main: abc123 first line\nsecond line', '2026-12-12 10:00:00 +0800'].join(NUL) +
      RS +
      '\n' +
      ['stash@{1}', 'On feature: custom message', '2026-12-11 09:00:00 +0800'].join(NUL) +
      RS +
      '\n';

    const entries = parseStashList(input);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.selector).toBe('stash@{0}');
    expect(entries[0]?.message).toContain('second line');
    expect(entries[1]?.date).toContain('2026-12-11');
  });

  it('rejects malformed selectors instead of guessing', () => {
    expect(() => parseStashList(['nope', 'msg', 'date'].join(NUL) + RS)).toThrow(/Malformed stash selector/);
  });

  it('derives the index and validates selectors', () => {
    expect(stashIndex('stash@{3}')).toBe(3);
    expect(stashIndex('stash@{-1}')).toBe(-1);
    expect(isValidStashSelector('stash@{0}')).toBe(true);
    expect(isValidStashSelector('stash@{0}; rm -rf /')).toBe(false);
  });

  it('returns an empty list for empty output', () => {
    expect(parseStashList('')).toEqual([]);
  });
});
