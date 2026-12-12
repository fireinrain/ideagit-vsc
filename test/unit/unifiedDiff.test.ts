import { describe, expect, it } from 'vitest';
import { buildPatchWithHunks, splitUnifiedDiff } from '../../src/git/parsers/unifiedDiff';

const PATCH = [
  'diff --git a/a.txt b/a.txt',
  'index 1111111..2222222 100644',
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,2 +1,2 @@',
  '-one',
  '+ONE',
  ' two',
  '@@ -10,2 +10,2 @@',
  '-ten',
  '+TEN',
  ' ten',
  '',
].join('\n');

describe('unifiedDiff', () => {
  it('splits file sections and hunks', () => {
    const files = splitUnifiedDiff(PATCH);
    expect(files).toHaveLength(1);
    expect(files[0]?.headerLines).toEqual([
      'diff --git a/a.txt b/a.txt',
      'index 1111111..2222222 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
    ]);
    expect(files[0]?.hunks.map((hunk) => hunk.index)).toEqual([0, 1]);
    expect(files[0]?.hunks[1]?.header).toBe('@@ -10,2 +10,2 @@');
  });

  it('rebuilds a patch with only selected hunks', () => {
    const file = splitUnifiedDiff(PATCH)[0]!;
    const onlySecond = buildPatchWithHunks(file, [1]);
    expect(onlySecond).toContain('@@ -10,2 +10,2 @@');
    expect(onlySecond).not.toContain('@@ -1,2 +1,2 @@');
    expect(onlySecond).toContain('+TEN');
    expect(onlySecond).not.toContain('+ONE');
    expect(onlySecond.startsWith('diff --git a/a.txt b/a.txt')).toBe(true);
  });

  it('returns an empty patch when no hunk is selected', () => {
    const file = splitUnifiedDiff(PATCH)[0]!;
    expect(buildPatchWithHunks(file, [])).toBe('');
  });

  it('handles multiple file sections', () => {
    const multi = `${PATCH}diff --git a/b.txt b/b.txt\n--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-x\n+y\n`;
    const files = splitUnifiedDiff(multi);
    expect(files).toHaveLength(2);
    expect(files[1]?.hunks).toHaveLength(1);
  });
});
