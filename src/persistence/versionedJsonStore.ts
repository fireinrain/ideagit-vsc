import { promises as fs, readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { FileHandle } from 'node:fs/promises';

export interface VersionedDocument<T> {
  version: number;
  data: T;
}

const LOCK_RETRY_MS = 25;
const LOCK_TIMEOUT_MS = 3000;
const STALE_LOCK_MS = 10_000;

/**
 * Small JSON document store shared by multiple VS Code windows (same
 * workspace storage directory).
 *
 * Writes take an exclusive lock file, re-read the latest document, apply the
 * caller's mutation and atomically rename a temp file over the target. Two
 * windows can therefore mutate concurrently without losing updates: each
 * mutation is applied to the freshest state instead of overwriting it.
 */
export class VersionedJsonStore<T> {
  constructor(
    private readonly filePath: string,
    private readonly defaults: () => T,
  ) {}

  /** Synchronous initial read for callers that need a cache at construction. */
  readSync(): VersionedDocument<T> {
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<VersionedDocument<T>>;
      if (typeof parsed.version === 'number' && parsed.data !== undefined) {
        return { version: parsed.version, data: parsed.data };
      }
    } catch {
      // Missing or corrupt file: start from defaults.
    }
    return { version: 0, data: this.defaults() };
  }

  async read(): Promise<VersionedDocument<T>> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8')) as Partial<VersionedDocument<T>>;
      if (typeof parsed.version === 'number' && parsed.data !== undefined) {
        return { version: parsed.version, data: parsed.data };
      }
    } catch {
      // Missing or corrupt file: start from defaults.
    }
    return { version: 0, data: this.defaults() };
  }

  async mutate(mutator: (data: T) => T): Promise<VersionedDocument<T>> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    return this.withLock(async () => {
      const current = await this.read();
      const nextData = mutator(current.data);
      // No-op mutations neither write nor bump the version.
      if (nextData === current.data) return current;
      const next: VersionedDocument<T> = { version: current.version + 1, data: nextData };
      await this.writeAtomic(next);
      return next;
    });
  }

  private async writeAtomic(document: VersionedDocument<T>): Promise<void> {
    const temp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(document, null, 2), 'utf8');
    await fs.rename(temp, this.filePath);
  }

  private async withLock<R>(task: () => Promise<R>): Promise<R> {
    const lockPath = `${this.filePath}.lock`;
    const started = Date.now();
    let handle: FileHandle | undefined;
    while (!handle) {
      try {
        handle = await fs.open(lockPath, 'wx');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        try {
          const stat = await fs.stat(lockPath);
          if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
            await fs.rm(lockPath, { force: true });
            continue;
          }
        } catch {
          // The lock disappeared between open and stat; retry immediately.
          continue;
        }
        if (Date.now() - started > LOCK_TIMEOUT_MS) {
          throw new Error('Timed out waiting for the changelist metadata lock.');
        }
        await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
      }
    }
    try {
      return await task();
    } finally {
      await handle.close().catch(() => undefined);
      await fs.rm(lockPath, { force: true }).catch(() => undefined);
    }
  }
}
