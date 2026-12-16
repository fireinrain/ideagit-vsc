import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { VersionedJsonStore } from '../../src/persistence/versionedJsonStore';

interface Counter {
  value: number;
}

const dirs: string[] = [];

function makeStore(): { store: VersionedJsonStore<Counter>; file: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'ideagit-vjs-'));
  dirs.push(dir);
  const file = path.join(dir, 'state.json');
  return { store: new VersionedJsonStore<Counter>(file, () => ({ value: 0 })), file };
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe('VersionedJsonStore', () => {
  it('starts from defaults when the file is missing or corrupt', async () => {
    const { store, file } = makeStore();
    expect(await store.read()).toEqual({ version: 0, data: { value: 0 } });
    writeFileSync(file, 'not json');
    expect(await store.read()).toEqual({ version: 0, data: { value: 0 } });
    expect(store.readSync()).toEqual({ version: 0, data: { value: 0 } });
  });

  it('mutates and increments the version', async () => {
    const { store } = makeStore();
    const first = await store.mutate((data) => ({ value: data.value + 1 }));
    expect(first).toEqual({ version: 1, data: { value: 1 } });
    const second = await store.mutate((data) => ({ value: data.value + 1 }));
    expect(second).toEqual({ version: 2, data: { value: 2 } });
  });

  it('does not lose updates from concurrent writers (two windows)', async () => {
    const { store, file } = makeStore();
    const secondWindow = new VersionedJsonStore<Counter>(file, () => ({ value: 0 }));

    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        (index % 2 === 0 ? store : secondWindow).mutate((data) => ({ value: data.value + 1 })),
      ),
    );

    const final = await store.read();
    expect(final.data.value).toBe(40);
    expect(final.version).toBe(40);
    // The file is always valid JSON (atomic rename).
    expect(JSON.parse(readFileSync(file, 'utf8')).data.value).toBe(40);
  });

  it('does not write or bump the version for no-op mutations', async () => {
    const { store } = makeStore();
    await store.mutate((data) => ({ value: data.value + 1 }));
    const same = await store.mutate((data) => data);
    expect(same).toEqual({ version: 1, data: { value: 1 } });
  });

  it('recovers from a stale lock', async () => {
    const { store, file } = makeStore();
    writeFileSync(`${file}.lock`, '');
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${file}.lock`, old, old);
    const result = await store.mutate((data) => ({ value: data.value + 1 }));
    expect(result.data.value).toBe(1);
  });
});
