import { describe, expect, it } from 'vitest';
import { LayoutStore, type MementoLike } from '../../src/persistence/layoutStore';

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

describe('LayoutStore', () => {
  it('saves and restores layouts per view', async () => {
    const store = new LayoutStore(fakeMemento());
    expect(store.get('log')).toBeUndefined();
    await store.save('log', { rightPaneWidth: 400, diffHeight: 200 });
    expect(store.get('log')).toEqual({ rightPaneWidth: 400, diffHeight: 200 });
    expect(store.get('commit')).toBeUndefined();
  });

  it('ignores malformed persisted values', async () => {
    const memento = fakeMemento();
    await memento.update('ideagit.layout.log', { a: 'x', b: 10, c: Number.NaN });
    const store = new LayoutStore(memento);
    expect(store.get('log')).toEqual({ b: 10 });
  });
});
