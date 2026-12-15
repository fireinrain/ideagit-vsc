import { describe, expect, it } from 'vitest';
import { buildCommitArgs } from '../../src/git/commitArgs';

describe('buildCommitArgs', () => {
  it('builds a plain commit', () => {
    expect(buildCommitArgs('feat: x')).toEqual(['commit', '-m', 'feat: x']);
  });

  it('adds amend, sign-off, sign and author flags', () => {
    expect(
      buildCommitArgs('msg', {
        amend: true,
        signoff: true,
        sign: true,
        author: 'Other Person <other@example.com>',
      }),
    ).toEqual([
      'commit',
      '-m',
      'msg',
      '--amend',
      '--signoff',
      '-S',
      '--author=Other Person <other@example.com>',
    ]);
  });
});
