import { describe, expect, it } from 'vitest';
import { parseUpstream } from '../../src/domain/repository/upstreamTarget';

describe('parseUpstream', () => {
  it('splits remote and branch', () => {
    expect(parseUpstream('origin/main')).toEqual({ remote: 'origin', branch: 'main' });
    expect(parseUpstream('upstream/feature/x')).toEqual({ remote: 'upstream', branch: 'feature/x' });
  });

  it('rejects missing or malformed upstreams', () => {
    expect(parseUpstream(undefined)).toBeUndefined();
    expect(parseUpstream('')).toBeUndefined();
    expect(parseUpstream('main')).toBeUndefined();
    expect(parseUpstream('/main')).toBeUndefined();
    expect(parseUpstream('origin/')).toBeUndefined();
  });
});
