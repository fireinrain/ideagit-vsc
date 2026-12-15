import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export interface ShelfMetadata {
  schemaVersion: 1;
  id: string;
  title: string;
  createdAt: number;
  repoId: string;
  repositoryRoot: string;
  baseCommit: string;
  branch?: string;
  includedPaths: string[];
  hasBinary: boolean;
  note?: string;
  /** Set when the patch was imported from a file instead of created in the IDE. */
  source?: 'imported';
  importedFrom?: string;
}

export interface ShelfEntry extends ShelfMetadata {
  /** Absolute directory containing metadata.json and changes.patch. */
  directory: string;
}

export interface CreateShelfInput {
  title: string;
  repoId: string;
  repositoryRoot: string;
  baseCommit: string;
  branch?: string;
  includedPaths: string[];
  patch: string;
  hasBinary: boolean;
  note?: string;
  source?: 'imported';
  importedFrom?: string;
}

const METADATA_FILE = 'metadata.json';
const PATCH_FILE = 'changes.patch';

/**
 * Filesystem-backed shelf store. A shelf is a plugin-managed patch plus
 * metadata - not a Git stash object. Writes go to a temporary directory and
 * are atomically renamed, so a crash never leaves a half-written shelf.
 */
export class ShelfStore {
  constructor(private readonly rootDir: string) {}

  private shelvesRoot(): string {
    return path.join(this.rootDir, 'shelves');
  }

  private repoDir(repoId: string): string {
    return path.join(this.shelvesRoot(), shelfRepoKey(repoId));
  }

  async create(input: CreateShelfInput): Promise<ShelfMetadata> {
    const id = `${Date.now()}-${randomUUID()}`;
    const repoDir = this.repoDir(input.repoId);
    await fs.mkdir(repoDir, { recursive: true });
    const tempDir = path.join(repoDir, `.tmp-${id}`);
    await fs.mkdir(tempDir, { recursive: true });

    const metadata: ShelfMetadata = {
      schemaVersion: 1,
      id,
      title: input.title,
      createdAt: Date.now(),
      repoId: input.repoId,
      repositoryRoot: input.repositoryRoot,
      baseCommit: input.baseCommit,
      includedPaths: input.includedPaths,
      hasBinary: input.hasBinary,
    };
    if (input.branch) metadata.branch = input.branch;
    if (input.note) metadata.note = input.note;
    if (input.source) metadata.source = input.source;
    if (input.importedFrom) metadata.importedFrom = input.importedFrom;

    try {
      await fs.writeFile(path.join(tempDir, PATCH_FILE), input.patch, 'utf8');
      await fs.writeFile(path.join(tempDir, METADATA_FILE), JSON.stringify(metadata, null, 2), 'utf8');
      await fs.rename(tempDir, path.join(repoDir, id));
    } catch (error) {
      await fs.rm(tempDir, { recursive: true, force: true });
      throw error;
    }
    return metadata;
  }

  /** Lists valid shelves, newest first. Malformed entries are skipped. */
  async list(repoId?: string): Promise<ShelfEntry[]> {
    const entries: ShelfEntry[] = [];
    const repoDirs = repoId ? [this.repoDir(repoId)] : await this.childDirs(this.shelvesRoot());
    for (const repoDir of repoDirs) {
      for (const shelfDir of await this.childDirs(repoDir)) {
        if (path.basename(shelfDir).startsWith('.tmp-')) continue;
        const metadataPath = path.join(shelfDir, METADATA_FILE);
        try {
          const parsed = JSON.parse(await fs.readFile(metadataPath, 'utf8')) as ShelfMetadata;
          if (parsed.schemaVersion !== 1 || typeof parsed.id !== 'string' || typeof parsed.repoId !== 'string') continue;
          entries.push({ ...parsed, directory: shelfDir });
        } catch {
          // Not a shelf (or a corrupt one): ignore rather than crash the list.
        }
      }
    }
    return entries.sort((a, b) => b.createdAt - a.createdAt);
  }

  async readPatch(entry: ShelfEntry): Promise<string> {
    return fs.readFile(path.join(entry.directory, PATCH_FILE), 'utf8');
  }

  async delete(entry: ShelfEntry): Promise<void> {
    await fs.rm(entry.directory, { recursive: true, force: true });
  }

  private async childDirs(parent: string): Promise<string[]> {
    try {
      const entries = await fs.readdir(parent, { withFileTypes: true });
      return entries.filter((item) => item.isDirectory()).map((item) => path.join(parent, item.name));
    } catch {
      return [];
    }
  }
}

/** Stable short directory key for a repository id (ids contain paths and ':'). */
export function shelfRepoKey(repoId: string): string {
  return createHash('sha256').update(repoId).digest('hex').slice(0, 16);
}

/** Safe .patch file name derived from a shelf title and a timestamp. */
export function shelfPatchFileName(title: string, timestamp: number): string {
  const safe =
    title
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'shelf';
  const date = new Date(timestamp).toISOString().replace(/[:.]/g, '-');
  return `${safe}-${date}.patch`;
}

/** Default shelf title for an imported patch file. */
export function shelfTitleFromFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  return base.replace(/\.(patch|diff)$/i, '').trim() || 'Imported shelf';
}
