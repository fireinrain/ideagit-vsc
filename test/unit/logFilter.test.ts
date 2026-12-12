import { describe, expect, it } from 'vitest';
import { isEmptyFilter, normalizeLogFilter } from '../../src/domain/commit/logFilter';
import { buildLogArgs } from '../../src/git/logOptions';
import { LOG_FORMAT } from '../../src/git/parsers/log';

describe('normalizeLogFilter', () => {
  it('trims strings and ignores empty values', () => {
    expect(normalizeLogFilter({ text: '  hello ', branch: '   ', author: 'Ann' })).toEqual({
      text: 'hello',
      author: 'Ann',
    });
    expect(
      normalizeLogFilter({ text: 'x', since: ' 2026-01-01 ', until: '2026-02-01', regex: true }),
    ).toEqual({ text: 'x', since: '2026-01-01', until: '2026-02-01', regex: true });
    expect(normalizeLogFilter({ range: ' a..b ', firstParent: true, order: 'topo' })).toEqual({
      range: 'a..b',
      firstParent: true,
      order: 'topo',
    });
  });

  it('only accepts hideMerges === true', () => {
    expect(normalizeLogFilter({ hideMerges: 'yes' })).toEqual({});
    expect(normalizeLogFilter({ hideMerges: true })).toEqual({ hideMerges: true });
  });

  it('drops non-object input', () => {
    expect(normalizeLogFilter(undefined)).toEqual({});
    expect(normalizeLogFilter('main')).toEqual({});
  });

  it('detects empty filters', () => {
    expect(isEmptyFilter({})).toBe(true);
    expect(isEmptyFilter({ branch: 'main' })).toBe(false);
  });
});

describe('buildLogArgs', () => {
  it('maps the filter to git log arguments with paging', () => {
    expect(
      buildLogArgs(
        {
          text: 'fix',
          author: 'Ann',
          branch: 'main',
          path: 'src',
          hideMerges: true,
          since: '2026-01-01',
          until: '2026-02-01',
        },
        50,
        25,
      ),
    ).toEqual([
      'log',
      `--format=${LOG_FORMAT}`,
      '--max-count=25',
      '--skip=50',
      '--date-order',
      '--fixed-strings',
      '--grep=fix',
      '--author=Ann',
      '--no-merges',
      '--after=2026-01-01',
      '--before=2026-02-01',
      'main',
      '--',
      'src',
    ]);
  });

  it('uses extended regex instead of fixed strings when requested', () => {
    const args = buildLogArgs({ text: 'fix|feat', regex: true }, 0, 10);
    expect(args).toContain('--extended-regexp');
    expect(args).not.toContain('--fixed-strings');
    expect(args).toContain('--grep=fix|feat');
  });

  it('supports range, first-parent and topological ordering', () => {
    const args = buildLogArgs(
      { range: 'main..feature', branch: 'main', firstParent: true, order: 'topo' },
      0,
      10,
    );
    expect(args).toContain('--topo-order');
    expect(args).not.toContain('--date-order');
    expect(args).toContain('--first-parent');
    expect(args).toContain('main..feature');
    // The range takes precedence over the branch filter.
    expect(args).not.toContain('main');
  });

  it('keeps paging even with an empty filter', () => {
    expect(buildLogArgs({}, 0, 50)).toEqual([
      'log',
      `--format=${LOG_FORMAT}`,
      '--max-count=50',
      '--skip=0',
      '--date-order',
    ]);
  });

  it('never lets a branch filter become an option', () => {
    const args = buildLogArgs({ branch: '--upload-pack=evil' }, 0, 10);
    expect(args).not.toContain('--upload-pack=evil');
  });
});
