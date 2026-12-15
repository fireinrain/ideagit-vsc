import * as path from 'node:path';
import type { RepositoryId } from '../domain/repository/repositoryId';
import { groupChanges, type ChangeGroupId, type ChangeGroups, type GroupedChange } from '../domain/status/changeGroups';
import { headLabel } from '../domain/repository/headState';
import { operationLabel } from '../domain/operation/operationState';
import { isPathInside } from '../common/pathSafety';
import type { RepositoryRegistry, RegisteredRepository } from './repositoryRegistry';
import { mapHead } from './refreshCoordinator';
import { buildPatchWithHunks, rebuildHunkWithLines, splitUnifiedDiff, type FileDiff } from '../git/parsers/unifiedDiff';
import type { RevisionSource } from '../git/gitRepository';

export interface ChangesSnapshot {
  repoId: RepositoryId;
  headLabel: string;
  operationLabel: string;
  groups: ChangeGroups;
}

export interface ChangesDiff {
  path: string;
  group: ChangeGroupId;
  patch: string;
  binary: boolean;
  truncated: boolean;
}

export type DiffParticipant =
  | { kind: 'empty' }
  | { kind: 'working'; path: string }
  | { kind: 'revision'; source: RevisionSource; path: string };

export interface DiffSides {
  left: DiffParticipant;
  right: DiffParticipant;
  title: string;
}

export type CommitOutcome = { ok: true } | { ok: false; error: string };

export interface ConflictStages {
  path: string;
  base: boolean;
  ours: boolean;
  theirs: boolean;
}

const MAX_PATCH_CHARS = 400_000;

/**
 * Read-only Commit workbench use cases: grouped file changes and per-file diff.
 * Every path coming from the webview is validated against a freshly read Git
 * status before any Git command runs.
 */
export class ChangesService {
  constructor(private readonly registry: RepositoryRegistry) {}

  async getChanges(repoId: RepositoryId): Promise<ChangesSnapshot | undefined> {
    const entry = this.registry.get(repoId);
    if (!entry) return undefined;
    const status = await entry.git.status();
    const operation = await entry.git.operationState(status);
    const head = mapHead(status);
    return {
      repoId,
      headLabel: head.kind === 'unknown' ? 'HEAD unknown' : headLabel(head),
      operationLabel: operationLabel(operation),
      groups: groupChanges(status.changes),
    };
  }

  async getDiff(repoId: RepositoryId, filePath: string, group: ChangeGroupId): Promise<ChangesDiff | undefined> {
    const entry = this.registry.get(repoId);
    if (!entry) return undefined;
    const snapshot = await this.getChanges(repoId);
    if (!snapshot) return undefined;
    const item = findItem(snapshot.groups, filePath, group);
    if (!item) throw new Error('File is not part of the selected change group.');

    let patch: string;
    if (group === 'staged') {
      patch = await entry.git.diffIndexToHead(diffPaths(item));
    } else if (group === 'untracked') {
      const absolute = path.resolve(entry.identity.rootPath, item.path);
      if (!isPathInside(entry.identity.rootPath, absolute)) {
        throw new Error('File is outside the repository.');
      }
      patch = await entry.git.diffUntracked(item.path);
    } else {
      patch = await entry.git.diffWorkingTree(diffPaths(item));
    }

    const binary = /Binary files .* differ|GIT binary patch/.test(patch);
    const truncated = patch.length > MAX_PATCH_CHARS;
    return {
      path: item.path,
      group,
      patch: truncated ? patch.slice(0, MAX_PATCH_CHARS) : patch,
      binary,
      truncated,
    };
  }

  /**
   * Resolves the two sides of the native diff for a change entry. The
   * participants are semantic; the UI turns them into URIs.
   */  async resolveDiff(repoId: RepositoryId, filePath: string, group: ChangeGroupId): Promise<DiffSides | undefined> {    const snapshot = await this.getChanges(repoId);
    if (!snapshot) return undefined;
    const item = findItem(snapshot.groups, filePath, group);
    if (!item) return undefined;

    switch (group) {
      case 'staged': {
        const left: DiffParticipant =
          item.status === 'A'
            ? { kind: 'empty' }
            : { kind: 'revision', source: 'HEAD', path: item.originalPath ?? item.path };
        const right: DiffParticipant =
          item.status === 'D' ? { kind: 'empty' } : { kind: 'revision', source: 'INDEX', path: item.path };
        return { left, right, title: `${item.path} (HEAD ↔ index)` };
      }
      case 'unstaged': {
        const left: DiffParticipant =
          item.status === 'A' ? { kind: 'empty' } : { kind: 'revision', source: 'INDEX', path: item.path };
        const right: DiffParticipant =
          item.status === 'D' ? { kind: 'empty' } : { kind: 'working', path: item.path };
        return { left, right, title: `${item.path} (index ↔ working tree)` };
      }
      case 'conflicted':
        // Unmerged index entries have no stage 0: show the working tree
        // (with conflict markers) against an empty document for now.
        return {
          left: { kind: 'empty' },
          right: { kind: 'working', path: item.path },
          title: `${item.path} (conflict)`,
        };
      case 'untracked':
        return {
          left: { kind: 'empty' },
          right: { kind: 'working', path: item.path },
          title: `${item.path} (untracked)`,
        };
    }
  }

  /**
   * Stages one file. Preflight re-reads status: the path must currently be an
   * unstaged or untracked change; conflicts use the resolve flow instead.
   */
  async stageFile(repoId: RepositoryId, filePath: string, group: ChangeGroupId): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    const snapshot = await this.getChanges(repoId);
    if (!snapshot) return false;
    const source =
      group === 'untracked' ? snapshot.groups.untracked : group === 'unstaged' ? snapshot.groups.unstaged : undefined;
    if (!source) throw new Error('Only unstaged or untracked files can be staged.');
    const item = findItem(snapshot.groups, filePath, group);
    if (!item) throw new Error('File is not an unstaged change.');
    await entry.git.stage([item.path]);
    return true;
  }

  /** Unstages one file after verifying it is currently staged. */
  async unstageFile(repoId: RepositoryId, filePath: string, group: ChangeGroupId): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    if (group !== 'staged') throw new Error('Only staged files can be unstaged.');
    const snapshot = await this.getChanges(repoId);
    if (!snapshot) return false;
    const item = findItem(snapshot.groups, filePath, group);
    if (!item) throw new Error('File is not a staged change.');
    await entry.git.unstage([item.path]);
    return true;
  }

  /**
   * Stages or unstages one hunk of a tracked file. The patch is regenerated
   * and re-parsed on the host; the hunk index must still exist.
   */
  async applyHunk(
    repoId: RepositoryId,
    filePath: string,
    group: ChangeGroupId,
    hunkIndex: number,
  ): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    const { file } = await this.loadSingleFileDiff(entry, filePath, group);
    if (!file.hunks.some((hunk) => hunk.index === hunkIndex)) {
      throw new Error('Hunk no longer exists. Refresh and try again.');
    }
    const selected = buildPatchWithHunks(file, [hunkIndex]);
    if (!selected) throw new Error('Could not rebuild the selected hunk.');
    await entry.git.applyToIndex(selected, group === 'staged');
    return true;
  }

  /** Stages or unstages individual lines of one hunk. */
  async applyHunkLines(
    repoId: RepositoryId,
    filePath: string,
    group: ChangeGroupId,
    hunkIndex: number,
    lineIndices: readonly number[],
  ): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    const { file } = await this.loadSingleFileDiff(entry, filePath, group);
    const hunk = file.hunks.find((candidate) => candidate.index === hunkIndex);
    if (!hunk) throw new Error('Hunk no longer exists. Refresh and try again.');
    const rebuilt = rebuildHunkWithLines(hunk, new Set(lineIndices));
    if (!rebuilt) throw new Error('The selected lines do not contain a change.');
    const patch = `${[...file.headerLines, rebuilt.header, ...rebuilt.lines].join('\n').replace(/\n+$/, '')}\n`;
    await entry.git.applyToIndex(patch, group === 'staged');
    return true;
  }

  private async loadSingleFileDiff(
    entry: RegisteredRepository,
    filePath: string,
    group: ChangeGroupId,
  ): Promise<{ file: FileDiff; item: GroupedChange }> {
    if (group !== 'staged' && group !== 'unstaged') {
      throw new Error('Hunk staging is only available for tracked staged or unstaged files.');
    }
    const snapshot = await this.getChanges(entry.identity.repoId);
    if (!snapshot) throw new Error('Unknown repository.');
    const item = findItem(snapshot.groups, filePath, group);
    if (!item) throw new Error('File is not part of the selected change group.');
    const patch =
      group === 'staged'
        ? await entry.git.diffIndexToHead(diffPaths(item))
        : await entry.git.diffWorkingTree(diffPaths(item));
    const files = splitUnifiedDiff(patch);
    if (files.length !== 1) throw new Error('Expected a single-file diff for hunk staging.');
    return { file: files[0] as FileDiff, item };
  }

  /**
   * Resolves a conflicted file by taking one index side and staging it.
   * Verifies that the side exists and that unmerged entries are gone after.
   */
  async takeConflictSide(
    repoId: RepositoryId,
    filePath: string,
    side: 'ours' | 'theirs',
  ): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    const snapshot = await this.getChanges(repoId);
    if (!snapshot) return false;
    const item = snapshot.groups.conflicted.find(
      (change) => change.path === filePath || change.originalPath === filePath,
    );
    if (!item) throw new Error('File is not a conflicted change.');
    const stages = await entry.git.unmergedEntries(item.path);
    const required = side === 'ours' ? 2 : 3;
    if (!stages.some((stage) => stage.stage === required)) {
      throw new Error(`Stage ${required} does not exist for this file.`);
    }
    await entry.git.resolveConflictSide(item.path, side);
    const remaining = await entry.git.unmergedEntries(item.path);
    if (remaining.length > 0) throw new Error('Git still reports unmerged entries for this file.');
    return true;
  }

  /**
   * Discards changes for one file. Conflicts are refused: they must be
   * resolved or aborted, never silently discarded.
   */
  async discardFile(repoId: RepositoryId, filePath: string, group: ChangeGroupId): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    if (group === 'conflicted') throw new Error('Conflicted files cannot be discarded. Resolve or abort the operation.');
    const snapshot = await this.getChanges(repoId);
    if (!snapshot) return false;
    const item = findItem(snapshot.groups, filePath, group);
    if (!item) throw new Error('File is not part of the selected change group.');
    const mode = group === 'staged' ? 'staged' : group === 'untracked' ? 'untracked' : 'worktree';
    await entry.git.discardPaths([item.path], mode);
    return true;
  }

  /**
   * Commits the index only. Preflight requires staged files and a message.
   * A hook/signing failure leaves the index and the caller's message intact.
   */
  async commit(
    repoId: RepositoryId,
    message: string,
    options: { amend?: boolean; signoff?: boolean; sign?: boolean; author?: string } = {},
  ): Promise<CommitOutcome> {
    const entry = this.registry.get(repoId);
    if (!entry) return { ok: false, error: 'Unknown repository.' };
    const trimmed = message.trim();
    if (!trimmed) return { ok: false, error: 'Commit message is required.' };
    const snapshot = await this.getChanges(repoId);
    if (!snapshot) return { ok: false, error: 'Unknown repository.' };
    if (options.amend) {
      if (!(await entry.git.headCommit())) {
        return { ok: false, error: 'Nothing to amend: the repository has no commits.' };
      }
    } else if (snapshot.groups.staged.length === 0) {
      return { ok: false, error: 'No staged changes to commit.' };
    }
    try {
      await entry.git.commit(trimmed, options);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Which unmerged stages exist for a conflicted file. */
  async getConflictStages(repoId: RepositoryId, filePath: string): Promise<ConflictStages | undefined> {
    const entry = this.registry.get(repoId);
    if (!entry) return undefined;
    const snapshot = await this.getChanges(repoId);
    if (!snapshot) return undefined;
    const item = snapshot.groups.conflicted.find(
      (change) => change.path === filePath || change.originalPath === filePath,
    );
    if (!item) return undefined;
    const entries = await entry.git.unmergedEntries(item.path);
    return {
      path: item.path,
      base: entries.some((unmerged) => unmerged.stage === 1),
      ours: entries.some((unmerged) => unmerged.stage === 2),
      theirs: entries.some((unmerged) => unmerged.stage === 3),
    };
  }

  /**
   * Stages the resolved working-tree file and re-reads the index: the conflict
   * is only considered resolved when Git no longer reports unmerged entries.
   */
  async markResolved(repoId: RepositoryId, filePath: string): Promise<boolean> {
    const entry = this.registry.get(repoId);
    if (!entry) return false;
    const snapshot = await this.getChanges(repoId);
    if (!snapshot) return false;
    const item = snapshot.groups.conflicted.find(
      (change) => change.path === filePath || change.originalPath === filePath,
    );
    if (!item) throw new Error('File is not a conflicted change.');
    await entry.git.stage([item.path]);
    const remaining = await entry.git.unmergedEntries(item.path);
    if (remaining.length > 0) {
      throw new Error('Git still reports unmerged entries for this file after staging.');
    }
    return true;
  }
}

function findItem(groups: ChangeGroups, filePath: string, group: ChangeGroupId): GroupedChange | undefined {
  return groups[group].find((item) => item.path === filePath || item.originalPath === filePath);
}

function diffPaths(item: GroupedChange): string[] {
  const paths = [item.originalPath, item.path].filter((value): value is string => Boolean(value));
  return [...new Set(paths)];
}
