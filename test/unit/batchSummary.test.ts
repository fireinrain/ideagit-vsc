import { describe, expect, it } from 'vitest';
import { summarizeBatch } from '../../src/application/batchSummary';

describe('summarizeBatch', () => {
  it('counts statuses and builds a message', () => {
    const summary = summarizeBatch([
      { repoId: 'a', status: 'ok' },
      { repoId: 'b', status: 'ok' },
      { repoId: 'c', status: 'failed', error: 'auth failed' },
      { repoId: 'd', status: 'skipped' },
    ]);
    expect(summary.succeeded).toBe(2);
    expect(summary.failed).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.message).toBe('2 succeeded, 1 failed, 1 skipped');
    expect(summary.failures).toEqual(['c: auth failed']);
  });

  it('omits zero counts and truncates long errors', () => {
    const summary = summarizeBatch([
      { repoId: 'a', label: 'repo-a', status: 'failed', error: `${'x'.repeat(300)}\nmore` },
    ]);
    expect(summary.message).toBe('0 succeeded, 1 failed');
    expect(summary.failures[0]?.startsWith('repo-a: ')).toBe(true);
    expect(summary.failures[0]?.endsWith('…')).toBe(true);
  });

  it('handles empty results', () => {
    expect(summarizeBatch([]).message).toBe('0 succeeded');
  });
});
