import { describe, expect, it } from 'vitest';
import { nextConflictIndex, summarizeConflictPaths } from '../../src/domain/operation/conflictNavigation';

describe('nextConflictIndex', () => {
  it('starts at the first/last entry', () => {
    expect(nextConflictIndex(-1, 3, 1)).toBe(0);
    expect(nextConflictIndex(-1, 3, -1)).toBe(2);
  });

  it('wraps around', () => {
    expect(nextConflictIndex(2, 3, 1)).toBe(0);
    expect(nextConflictIndex(0, 3, -1)).toBe(2);
    expect(nextConflictIndex(1, 3, 1)).toBe(2);
  });

  it('handles an empty list and stale cursors', () => {
    expect(nextConflictIndex(0, 0, 1)).toBe(-1);
    expect(nextConflictIndex(99, 3, 1)).toBe(0);
  });
});

describe('summarizeConflictPaths', () => {
  it('lists up to the maximum and marks truncation', () => {
    expect(summarizeConflictPaths([])).toBe('');
    expect(summarizeConflictPaths(['a.ts', 'b.ts'])).toBe('a.ts, b.ts');
    expect(summarizeConflictPaths(['a.ts', 'b.ts', 'c.ts', 'd.ts'])).toBe('a.ts, b.ts, c.ts, …');
    expect(summarizeConflictPaths(['a.ts', 'b.ts', 'c.ts'], 1)).toBe('a.ts, …');
  });
});
