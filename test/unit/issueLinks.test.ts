import { describe, expect, it } from 'vitest';
import { linkifyIssues } from '../../src/domain/hosting/issueLinks';

const PATTERN = '(ABC-\\d+)';
const TEMPLATE = 'https://issues.example.com/browse/$1';

describe('linkifyIssues', () => {
  it('splits text and matched issue links', () => {
    expect(linkifyIssues('fix ABC-12 and ABC-34 now', PATTERN, TEMPLATE)).toEqual([
      { text: 'fix ' },
      { text: 'ABC-12', url: 'https://issues.example.com/browse/ABC-12' },
      { text: ' and ' },
      { text: 'ABC-34', url: 'https://issues.example.com/browse/ABC-34' },
      { text: ' now' },
    ]);
  });

  it('supports $0 for the whole match', () => {
    expect(linkifyIssues('see ABC-1', 'ABC-\\d+', 'https://x/$0')).toEqual([
      { text: 'see ' },
      { text: 'ABC-1', url: 'https://x/ABC-1' },
    ]);
  });

  it('returns plain text when disabled, invalid or not http(s)', () => {
    expect(linkifyIssues('ABC-1', '', TEMPLATE)).toEqual([{ text: 'ABC-1' }]);
    expect(linkifyIssues('ABC-1', '(', TEMPLATE)).toEqual([{ text: 'ABC-1' }]);
    expect(linkifyIssues('ABC-1', PATTERN, 'javascript:alert($1)')).toEqual([{ text: 'ABC-1' }]);
    expect(linkifyIssues('no issues here', PATTERN, TEMPLATE)).toEqual([{ text: 'no issues here' }]);
  });

  it('leaves unmatched captures empty instead of "undefined"', () => {
    expect(linkifyIssues('ABC-1', '(ABC)-(\\d+)', 'https://x/$1/$3')).toEqual([
      { text: 'ABC-1', url: 'https://x/ABC/' },
    ]);
  });
});
