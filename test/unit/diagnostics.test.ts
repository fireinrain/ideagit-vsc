import { describe, expect, it } from 'vitest';
import { formatCommandRecord, sanitizeGitArgs } from '../../src/git/diagnostics';
import type { GitCommandRecord } from '../../src/git/gitRunner';

describe('sanitizeGitArgs', () => {
  it('hides commit messages', () => {
    expect(sanitizeGitArgs(['commit', '-m', 'secret message'])).toEqual(['commit', '-m', '<message>']);
    expect(sanitizeGitArgs(['commit', '--message=secret'])).toEqual(['commit', '--message=<message>']);
  });

  it('hides search filters', () => {
    expect(sanitizeGitArgs(['log', '--grep=confidential', '--author=someone'])).toEqual([
      'log',
      '--grep=<filter>',
      '--author=<filter>',
    ]);
  });

  it('hides remote URLs including embedded credentials', () => {
    expect(sanitizeGitArgs(['push', 'https://user:token@example.com/repo.git', 'main'])).toEqual([
      'push',
      '<url>',
      'main',
    ]);
    expect(sanitizeGitArgs(['fetch', 'git@example.com:repo.git'])).toEqual(['fetch', '<url>']);
  });

  it('keeps ordinary arguments and paths', () => {
    expect(sanitizeGitArgs(['status', '--porcelain=v2', '-z', '--branch'])).toEqual([
      'status',
      '--porcelain=v2',
      '-z',
      '--branch',
    ]);
    expect(sanitizeGitArgs(['diff', '--', 'src/a.ts'])).toEqual(['diff', '--', 'src/a.ts']);
  });
});

describe('formatCommandRecord', () => {
  it('includes exit code, duration and sanitized args only', () => {
    const record: GitCommandRecord = {
      at: Date.now(),
      args: ['commit', '-m', 'secret'],
      cwd: '/repo',
      exitCode: 1,
      durationMs: 12,
      cancelled: false,
      timedOut: true,
    };
    const line = formatCommandRecord(record, 0);
    expect(line).toContain('exit=1');
    expect(line).toContain('12ms');
    expect(line).toContain('timedOut');
    expect(line).toContain('<message>');
    expect(line).not.toContain('secret');
  });
});
