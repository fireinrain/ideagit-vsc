import { describe, expect, it } from 'vitest';
import { nextConflictIndex } from '../../src/domain/operation/conflictNavigation';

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
