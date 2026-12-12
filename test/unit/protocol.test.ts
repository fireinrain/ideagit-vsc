import { describe, expect, it } from 'vitest';
import { parseWebviewMessage, PROTOCOL_VERSION } from '../../src/protocol/messages';

const base = { v: PROTOCOL_VERSION, requestId: 'r1' };

describe('parseWebviewMessage', () => {
  it('accepts a well-formed log query', () => {
    const message = parseWebviewMessage({
      ...base,
      type: 'log.query',
      repoId: 'repo-1',
      payload: { filter: { text: '  fix bug  ', branch: 'main', hideMerges: true } },
    });
    expect(message).toMatchObject({
      type: 'log.query',
      payload: { filter: { text: 'fix bug', branch: 'main', hideMerges: true } },
    });
  });

  it('rejects unknown protocol versions', () => {
    expect(parseWebviewMessage({ ...base, v: 2, type: 'ready', payload: {} })).toBeUndefined();
  });

  it('rejects unknown message types', () => {
    expect(parseWebviewMessage({ ...base, type: 'git.exec', payload: { args: ['push'] } })).toBeUndefined();
  });

  it('rejects a missing request id', () => {
    expect(parseWebviewMessage({ v: PROTOCOL_VERSION, type: 'ready', payload: {} })).toBeUndefined();
  });

  it('rejects non-hex commit hashes', () => {
    expect(
      parseWebviewMessage({ ...base, type: 'commit.select', payload: { hash: '--upload-pack=evil' } }),
    ).toBeUndefined();
  });

  it('accepts commit selection with an optional parent', () => {
    expect(
      parseWebviewMessage({ ...base, type: 'commit.select', payload: { hash: 'abcdef12', parentHash: '12345678' } }),
    ).toMatchObject({ payload: { hash: 'abcdef12', parentHash: '12345678' } });
  });

  it('accepts known commit actions and rejects unknown ones', () => {
    expect(
      parseWebviewMessage({ ...base, type: 'commit.action', payload: { hash: 'abcdef12', action: 'checkout' } }),
    ).toMatchObject({ type: 'commit.action', payload: { action: 'checkout' } });
    expect(
      parseWebviewMessage({ ...base, type: 'commit.action', payload: { hash: 'abcdef12', action: 'resetHard' } }),
    ).toBeUndefined();
  });

  it('rejects file requests with NUL in the path', () => {
    expect(
      parseWebviewMessage({
        ...base,
        type: 'diff.open',
        payload: { hash: 'abcdef12', parentHash: '12345678', path: 'a\0b' },
      }),
    ).toBeUndefined();
  });

  it('drops unknown filter keys and clamps values', () => {
    const message = parseWebviewMessage({
      ...base,
      type: 'log.query',
      payload: { filter: { text: 'x'.repeat(500), evil: 'drop table' } },
    });
    if (message?.type !== 'log.query') throw new Error('expected log.query');
    expect(message.payload.filter.text).toBeUndefined();
    expect(message.payload.filter).not.toHaveProperty('evil');
  });

  it('rejects raw payloads (non-object)', () => {
    expect(parseWebviewMessage('ready')).toBeUndefined();
    expect(parseWebviewMessage(null)).toBeUndefined();
    expect(parseWebviewMessage([{ ...base, type: 'ready' }])).toBeUndefined();
  });

  it('validates layout.save payloads', () => {
    expect(
      parseWebviewMessage({
        ...base,
        type: 'layout.save',
        payload: { panes: { rightPaneWidth: 400, diffHeight: 200 } },
      }),
    ).toMatchObject({ payload: { panes: { rightPaneWidth: 400, diffHeight: 200 } } });
    expect(parseWebviewMessage({ ...base, type: 'layout.save', payload: { panes: { a: '400' } } })).toBeUndefined();
    expect(parseWebviewMessage({ ...base, type: 'layout.save', payload: { panes: { a: -1 } } })).toBeUndefined();
    expect(parseWebviewMessage({ ...base, type: 'layout.save', payload: {} })).toBeUndefined();
  });
});
