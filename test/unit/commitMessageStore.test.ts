import { describe, expect, it } from 'vitest';
import { CommitMessageStore } from '../../src/persistence/commitMessageStore';
import type { MementoLike } from '../../src/persistence/memento';

function fakeMemento(): MementoLike & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get<T>(key: string, defaultValue: T): T {
      return (data.has(key) ? data.get(key) : defaultValue) as T;
    },
    update(key: string, value: unknown): Thenable<void> {
      data.set(key, value);
      return Promise.resolve();
    },
  };
}

describe('CommitMessageStore', () => {
  it('keeps newest first, de-duplicates and trims', async () => {
    const store = new CommitMessageStore(fakeMemento());
    await store.add('first');
    await store.add('second');
    await store.add('  first  ');
    expect(store.list()).toEqual(['first', 'second']);
  });

  it('ignores empty messages and caps the list', async () => {
    const store = new CommitMessageStore(fakeMemento());
    await store.add('   ');
    expect(store.list()).toEqual([]);
    for (let index = 0; index < 25; index++) await store.add(`message ${index}`);
    const list = store.list();
    expect(list).toHaveLength(20);
    expect(list[0]).toBe('message 24');
  });

  it('tolerates malformed stored data', () => {
    const memento = fakeMemento();
    memento.data.set('ideagit.commitMessages.v1', ['ok', 42, null, '  ']);
    expect(new CommitMessageStore(memento).list()).toEqual(['ok']);
  });
});
