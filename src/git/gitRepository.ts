import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { GitRunner } from './gitRunner';
import type { RepositoryIdentity } from './repositoryIdentity';
import { parsePorcelainV2, type PorcelainStatus } from './parsers/porcelainV2';
import { FOR_EACH_REF_FORMAT, parseForEachRef, type ParsedRef } from './parsers/forEachRef';
import { LOG_FORMAT, parseLog, parseLogRecord, SHOW_FORMAT, type ParsedLogEntry } from './parsers/log';
import { parseWorktreeList, type WorktreeListEntry } from './parsers/worktree';
import {
  isValidStashSelector,
  parseStashList,
  STASH_LIST_FORMAT,
  type ParsedStashEntry,
} from './parsers/stashList';
import { parseBlame, type BlameLine } from './parsers/blame';
import { classifyGitFailure, type GitFailure } from './gitError';
import { buildLogArgs } from './logOptions';
import { buildCommitArgs } from './commitArgs';
import { detectGitCapabilities, type GitCapabilities } from './capabilities';
import type { LogFilter } from '../domain/commit/logFilter';
import type { OperationState } from '../domain/operation/operationState';
import type { FileChangeEntry } from '../domain/commit/commit';

export class GitCommandError extends Error {
  constructor(readonly failure: GitFailure) {
    super(failure.summary);
    this.name = 'GitCommandError';
  }
}

export type PullStrategy = 'merge' | 'rebase' | 'ff-only';

export type ConflictOperationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export type SkippableOperationKind = 'rebase' | 'cherry-pick' | 'revert';

export type RevisionSource = 'HEAD' | 'INDEX' | 'BASE' | 'OURS' | 'THEIRS';

export interface UnmergedEntry {
  path: string;
  mode: string;
  objectId: string;
  stage: 1 | 2 | 3;
}

interface ExecOptions {
  stdin?: string | Buffer;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * Repository-scoped Git CLI port. Every command runs with the repository root
 * as cwd through the shared GitRunner (argv array, no shell).
 */
export class GitRepository {
  private capabilitiesPromise: Promise<GitCapabilities> | undefined;

  constructor(
    readonly identity: RepositoryIdentity,
    private readonly runner: GitRunner,
  ) {}

  get rootPath(): string {
    return this.identity.rootPath;
  }

  /** Probed once per repository; unknown versions keep features enabled. */
  private capabilities(): Promise<GitCapabilities> {
    this.capabilitiesPromise ??= detectGitCapabilities(this.runner, this.rootPath);
    return this.capabilitiesPromise;
  }

  private async exec(args: string[], options: ExecOptions = {}) {
    const result = await this.runner.run({ args, cwd: this.rootPath, ...options });
    if (result.exitCode !== 0) {
      throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
    }
    return result;
  }

  async status(): Promise<PorcelainStatus> {
    const result = await this.exec(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=normal']);
    return parsePorcelainV2(result.stdout);
  }

  async refs(): Promise<ParsedRef[]> {
    const result = await this.exec(['for-each-ref', `--format=${FOR_EACH_REF_FORMAT}`, '--sort=-committerdate']);
    return parseForEachRef(result.stdout);
  }

  /** Reads a Git config value; undefined when unset. */
  async getConfig(key: string): Promise<string | undefined> {
    const result = await this.runner.run({ args: ['config', '--get', key], cwd: this.rootPath });
    if (result.exitCode === 0) return result.stdout.toString('utf8').trim() || undefined;
    if (result.exitCode === 1) return undefined;
    throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
  }

  async remotes(): Promise<string[]> {
    const result = await this.exec(['remote']);
    return result.stdout
      .toString('utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  /** Configured URL for a remote; undefined when the remote does not exist. */
  async remoteUrl(name: string): Promise<string | undefined> {
    const result = await this.runner.run({ args: ['remote', 'get-url', name], cwd: this.rootPath });
    if (result.exitCode === 0) return result.stdout.toString('utf8').trim() || undefined;
    if (result.exitCode === 2) return undefined;
    throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
  }

  /** Default branch name of a remote (from refs/remotes/<remote>/HEAD), if known. */
  async remoteDefaultBranch(remote: string): Promise<string | undefined> {
    const result = await this.runner.run({
      args: ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`],
      cwd: this.rootPath,
    });
    if (result.exitCode !== 0) return undefined;
    const name = result.stdout.toString('utf8').trim();
    return name.startsWith(`${remote}/`) ? name.slice(remote.length + 1) : name;
  }

  async worktrees(): Promise<WorktreeListEntry[]> {
    const result = await this.exec(['worktree', 'list', '--porcelain']);
    return parseWorktreeList(result.stdout.toString('utf8'));
  }

  /**
   * Detects multi-step operations from Git metadata plus unmerged index
   * entries. Paths are asked from Git (`rev-parse --git-path`) instead of
   * assuming a `.git` layout.
   */
  async operationState(status?: PorcelainStatus): Promise<OperationState> {
    const currentStatus = status ?? (await this.status());
    const conflicts = currentStatus.changes.filter((change) => change.conflicted).length;
    const [rebaseMerge, rebaseApply, mergeHead, cherryPickHead, revertHead] = await Promise.all([
      this.gitPathExists('rebase-merge'),
      this.gitPathExists('rebase-apply'),
      this.gitPathExists('MERGE_HEAD'),
      this.gitPathExists('CHERRY_PICK_HEAD'),
      this.gitPathExists('REVERT_HEAD'),
    ]);
    if (rebaseMerge || rebaseApply) return { kind: 'rebase', conflicts };
    if (mergeHead) return { kind: 'merge', conflicts };
    if (cherryPickHead) return { kind: 'cherry-pick', conflicts };
    if (revertHead) return { kind: 'revert', conflicts };
    if (conflicts > 0) return { kind: 'sequencer', conflicts };
    return { kind: 'idle' };
  }

  private async gitPathExists(gitPath: string): Promise<boolean> {
    const result = await this.runner.run({ args: ['rev-parse', '--git-path', gitPath], cwd: this.rootPath });
    if (result.exitCode !== 0) return false;
    const resolved = path.resolve(this.rootPath, result.stdout.toString('utf8').trim());
    try {
      await fs.access(resolved);
      return true;
    } catch {
      return false;
    }
  }

  async logPage(filter: LogFilter, skip: number, maxEntries: number, signal?: AbortSignal): Promise<ParsedLogEntry[]> {
    const result = await this.runner.run({
      args: buildLogArgs(filter, skip, maxEntries),
      cwd: this.rootPath,
      ...(signal ? { signal } : {}),
    });
    if (result.exitCode !== 0) {
      const stderr = result.stderr.toString('utf8');
      // An unborn repository has no HEAD commits yet: an empty log is correct.
      if (/does not have any commits yet|bad default revision|unknown revision/i.test(stderr)) {
        return [];
      }
      throw new GitCommandError(classifyGitFailure(result.exitCode, stderr));
    }
    return parseLog(result.stdout);
  }

  async showCommit(hash: string): Promise<ParsedLogEntry | undefined> {
    const result = await this.exec(['show', '-s', `--format=${SHOW_FORMAT}`, hash, '--']);
    return parseLogRecord(result.stdout.toString('utf8'));
  }

  async changedFiles(parentHash: string, hash: string): Promise<FileChangeEntry[]> {
    const result = await this.exec(['diff', '--name-status', '-z', '-M', parentHash, hash]);
    return parseNameStatusZ(result.stdout);
  }

  async diffPatch(parentHash: string, hash: string, filePath: string): Promise<string> {
    const result = await this.exec([
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '-M',
      parentHash,
      hash,
      '--',
      filePath,
    ]);
    return result.stdout.toString('utf8');
  }

  /** index vs HEAD patch for the given paths. */
  async diffIndexToHead(paths: readonly string[]): Promise<string> {
    const result = await this.exec([
      'diff',
      '--cached',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '-M',
      '--',
      ...paths,
    ]);
    return result.stdout.toString('utf8');
  }

  /** working tree vs index patch for the given paths. */
  async diffWorkingTree(paths: readonly string[]): Promise<string> {
    const result = await this.exec(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '--', ...paths]);
    return result.stdout.toString('utf8');
  }

  /**
   * Patch for an untracked file. `git diff --no-index` exits 1 when files
   * differ, which is the normal case here, so that exit code is accepted.
   */
  async diffUntracked(filePath: string): Promise<string> {
    const absolute = path.resolve(this.rootPath, filePath);
    const result = await this.runner.run({
      args: ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '--', '/dev/null', absolute],
      cwd: this.rootPath,
    });
    if (result.exitCode !== 0 && result.exitCode !== 1) {
      throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
    }
    return result.stdout.toString('utf8');
  }

  /**
   * Content of a file at HEAD, in the index (stage 0) or in one of the three
   * unmerged stages (base/ours/theirs). Used as a side of native diffs and the
   * merge editor. Throws when the path does not exist there.
   */
  async showRevisionFile(source: RevisionSource, filePath: string): Promise<Buffer> {
    const spec =
      source === 'HEAD'
        ? `HEAD:${filePath}`
        : source === 'INDEX'
          ? `:${filePath}`
          : source === 'BASE'
            ? `:1:${filePath}`
            : source === 'OURS'
              ? `:2:${filePath}`
              : `:3:${filePath}`;
    const result = await this.exec(['show', spec]);
    return result.stdout;
  }

  /** Unmerged index entries (stages 1/2/3) for one path. */
  async unmergedEntries(filePath: string): Promise<UnmergedEntry[]> {
    const result = await this.exec(['ls-files', '-u', '-z', '--', filePath]);
    const entries: UnmergedEntry[] = [];
    for (const record of result.stdout.toString('utf8').split('\0')) {
      if (!record) continue;
      const tab = record.indexOf('\t');
      if (tab === -1) continue;
      const meta = record.slice(0, tab).split(' ');
      const path = record.slice(tab + 1);
      const mode = meta[0];
      const objectId = meta[1];
      const stage = Number(meta[2]);
      if (!mode || !objectId || (stage !== 1 && stage !== 2 && stage !== 3)) continue;
      entries.push({ path, mode, objectId, stage });
    }
    return entries;
  }

  /**
   * Resolves a conflict by taking one side from the index (stage 2 = ours,
   * stage 3 = theirs) and staging the result. Callers must explain the
   * operation context: during a rebase "ours"/"theirs" are not what users
   * usually expect.
   */
  async resolveConflictSide(filePath: string, side: 'ours' | 'theirs'): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['checkout', side === 'ours' ? '--ours' : '--theirs', '--', filePath]);
      await this.exec(['add', '--', filePath]);
    });
  }

  /** Reads a blob at a revision without interpolating `ref:path` into one argument. */
  async showFile(ref: string, filePath: string): Promise<Buffer> {
    const tree = await this.exec(['ls-tree', '-z', ref, '--', filePath]);
    const first = tree.stdout.toString('utf8').split('\0')[0] ?? '';
    const match = /^\d+ \w+ ([0-9a-f]+)\t/.exec(first);
    if (!match) {
      throw new Error(`Path not found at revision: ${filePath}`);
    }
    const objectId = match[1] as string;
    const blob = await this.exec(['cat-file', 'blob', objectId]);
    return blob.stdout;
  }

  /** Detaches HEAD at `commit`. Mutation is serialized per common Git dir. */
  async checkoutCommit(commit: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['checkout', commit]);
    });
  }

  /** Checks out a branch, optionally creating it from HEAD. */
  async checkoutBranch(name: string, create = false): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const args = ['checkout'];
      if (create) args.push('-b');
      args.push(name);
      await this.exec(args);
    });
  }

  /** Creates a local branch tracking a remote-tracking ref and checks it out. */
  async checkoutTrackingBranch(localName: string, remoteRef: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['checkout', '-b', localName, '--track', remoteRef]);
    });
  }

  async localBranchExists(name: string): Promise<boolean> {
    const result = await this.runner.run({
      args: ['show-ref', '--verify', '--quiet', `refs/heads/${name}`],
      cwd: this.rootPath,
    });
    if (result.exitCode === 0) return true;
    if (result.exitCode === 1) return false;
    throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
  }

  async renameBranch(oldName: string, newName: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['branch', '-m', oldName, newName]);
    });
  }

  /** Points a local branch at an upstream (e.g. origin/main). */
  async setBranchUpstream(branch: string, upstream: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['branch', `--set-upstream-to=${upstream}`, branch]);
    });
  }

  async unsetBranchUpstream(branch: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['branch', '--unset-upstream', branch]);
    });
  }

  async deleteBranch(name: string, force: boolean): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['branch', force ? '-D' : '-d', name]);
    });
  }

  /** True when `name` is reachable from `into` (no commits would be lost). */
  async isBranchMerged(name: string, into = 'HEAD'): Promise<boolean> {
    const result = await this.runner.run({
      args: ['merge-base', '--is-ancestor', name, into],
      cwd: this.rootPath,
    });
    if (result.exitCode === 0) return true;
    if (result.exitCode === 1) return false;
    throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
  }

  /** Merges `ref` into the current branch. Conflicts keep MERGE_HEAD. */
  async merge(ref: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['merge', '--no-edit', ref]);
    });
  }

  /** Rebases the current branch onto `onto`. Conflicts keep rebase state. */
  async rebase(onto: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['rebase', onto]);
    });
  }

  /** Commits reachable from HEAD but not from `base`, oldest first. */
  async commitsSince(base: string, limit: number): Promise<ParsedLogEntry[]> {
    const result = await this.exec([
      'log',
      '--reverse',
      `--max-count=${limit}`,
      `--format=${LOG_FORMAT}`,
      `${base}..HEAD`,
    ]);
    return parseLog(result.stdout);
  }

  /**
   * Runs `git rebase -i <base>` with a caller-provided sequence editor.
   * The editor path and its environment are fixed strings written by the
   * extension, never user input interpolated into a shell command.
   */
  async rebaseWithSequenceEditor(base: string, env: Record<string, string>): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const result = await this.runner.run({
        args: ['rebase', '--interactive', base],
        cwd: this.rootPath,
        env,
      });
      if (result.exitCode !== 0) {
        throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
      }
    });
  }

  /** Creates a branch at `startPoint` without touching the working tree. */
  async createBranch(name: string, startPoint: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['branch', name, startPoint]);
    });
  }

  /** Uses Git's own ref-name rules; the name is passed as one argv element. */
  async isValidBranchName(name: string): Promise<boolean> {
    const result = await this.runner.run({
      args: ['check-ref-format', '--branch', name],
      cwd: this.rootPath,
    });
    return result.exitCode === 0;
  }

  /** Stages exactly the given paths (file-level only, never `-A`). */
  async stage(paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['add', '--', ...paths]);
    });
  }

  /** Unstages exactly the given paths, with a reset fallback for old Git. */
  async unstage(paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    const capabilities = await this.capabilities();
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      if (!capabilities.restoreStaged) {
        await this.exec(['reset', '--', ...paths]);
        return;
      }
      const restored = await this.runner.run({
        args: ['restore', '--staged', '--', ...paths],
        cwd: this.rootPath,
      });
      if (restored.exitCode === 0) return;
      const stderr = restored.stderr.toString('utf8');
      if (restored.exitCode === 129 || /not a git command|unknown subcommand/i.test(stderr)) {
        await this.exec(['reset', '--', ...paths]);
        return;
      }
      throw new GitCommandError(classifyGitFailure(restored.exitCode, stderr));
    });
  }

  /**
   * Commits exactly what is in the index. Hooks, signing and user config are
   * left to Git; a failure never touches the index.
   */
  async commit(
    message: string,
    options: { amend?: boolean; signoff?: boolean; sign?: boolean; author?: string } = {},
  ): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(buildCommitArgs(message, options));
    });
  }

  /** Fetches one remote (or all when omitted). Updates remote-tracking refs only. */
  async fetch(remote: string | undefined, signal?: AbortSignal, prune = false): Promise<void> {
    const args = ['fetch'];
    if (prune) args.push('--prune');
    if (remote) args.push(remote);
    else args.push('--all');
    await this.runNetwork(args, signal);
  }

  /** Pushes a branch. Never forces; upstream is only set when requested. */
  async push(remote: string, branch: string, options: { setUpstream?: boolean } = {}, signal?: AbortSignal): Promise<void> {
    const args = ['push'];
    if (options.setUpstream) args.push('--set-upstream');
    args.push(remote, branch);
    await this.runNetwork(args, signal);
  }

  /**
   * Pulls with an explicit strategy. `--no-autostash` is always passed so a
   * user-level rebase.autoStash / merge.autoStash setting cannot silently stash
   * their work. A conflict leaves Git's operation state in place; callers must
   * re-read it instead of assuming the pull either fully succeeded or failed.
   */
  async pull(
    remote: string,
    branch: string,
    strategy: PullStrategy,
    signal?: AbortSignal,
  ): Promise<void> {
    const strategyFlag = strategy === 'merge' ? '--no-rebase' : strategy === 'rebase' ? '--rebase' : '--ff-only';
    const args = ['pull', '--no-edit'];
    // --no-autostash is only passed when the Git version understands it.
    if ((await this.capabilities()).pullNoAutostash) args.push('--no-autostash');
    args.push(strategyFlag, remote, branch);
    await this.runNetwork(args, signal);
  }

  /**
   * Continues a multi-step operation after conflicts were resolved and
   * staged. GIT_EDITOR=true prevents a blocking editor for commit messages.
   * A non-zero exit can mean "next conflict" rather than failure, so callers
   * re-read operation state afterwards.
   */
  async continueOperation(kind: ConflictOperationKind): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const result = await this.runner.run({
        args: [kind, '--continue'],
        cwd: this.rootPath,
        env: { GIT_EDITOR: 'true' },
      });
      if (result.exitCode !== 0) {
        throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
      }
    });
  }

  /** Aborts the operation and restores the pre-operation state. */
  async abortOperation(kind: ConflictOperationKind): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec([kind, '--abort']);
    });
  }

  /**
   * Skips the current step of a sequencer operation. Merge has no equivalent.
   * Skipping drops the current commit's changes from the operation.
   */
  async skipOperation(kind: SkippableOperationKind): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec([kind, '--skip']);
    });
  }

  async stashList(): Promise<ParsedStashEntry[]> {
    const result = await this.exec(['stash', 'list', `--format=${STASH_LIST_FORMAT}`]);
    return parseStashList(result.stdout);
  }

  /** Files changed by a stash entry. */
  async stashFiles(selector: string): Promise<FileChangeEntry[]> {
    this.assertStashSelector(selector);
    const result = await this.exec(['stash', 'show', '--name-status', '-z', selector]);
    return parseNameStatusZ(result.stdout);
  }

  /** Full patch of a stash entry. */
  async stashPatch(selector: string): Promise<string> {
    this.assertStashSelector(selector);
    const result = await this.exec(['stash', 'show', '-p', '--no-color', selector]);
    return result.stdout.toString('utf8');
  }

  /** Patch of a single file inside a stash entry. */
  async stashFilePatch(selector: string, filePath: string): Promise<string> {
    this.assertStashSelector(selector);
    // `git stash show` does not accept a pathspec; diff against the stash's
    // first parent (the base commit) instead.
    const result = await this.exec(['diff', '--no-color', `${selector}^1`, selector, '--', filePath]);
    return result.stdout.toString('utf8');
  }

  async stashCreate(message: string, includeUntracked: boolean, paths?: readonly string[]): Promise<void> {
    if (paths && paths.length > 0 && !(await this.capabilities()).stashPathspec) {
      throw new Error('Stashing selected files requires Git 2.13 or newer.');
    }
    const args = ['stash', 'push'];
    if (includeUntracked) args.push('--include-untracked');
    if (message) args.push('-m', message);
    if (paths && paths.length > 0) args.push('--', ...paths);
    await this.runStashMutation(args);
  }

  async stashApply(selector: string): Promise<void> {
    this.assertStashSelector(selector);
    await this.runStashMutation(['stash', 'apply', selector]);
  }

  async stashPop(selector: string): Promise<void> {
    this.assertStashSelector(selector);
    await this.runStashMutation(['stash', 'pop', selector]);
  }

  async stashDrop(selector: string): Promise<void> {
    this.assertStashSelector(selector);
    await this.runStashMutation(['stash', 'drop', selector]);
  }

  private assertStashSelector(selector: string): void {
    if (!isValidStashSelector(selector)) throw new Error(`Invalid stash selector: ${selector}`);
  }

  private async runStashMutation(args: string[]): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(args);
    });
  }

  /** Adds a worktree. Either checks out an existing branch or creates one. */
  async worktreeAdd(
    targetPath: string,
    options: { branch?: string; startPoint?: string; createBranch?: boolean } = {},
  ): Promise<void> {
    const absolute = path.resolve(targetPath);
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const args = ['worktree', 'add'];
      if (options.createBranch) {
        if (!options.branch) throw new Error('A branch name is required when creating a branch.');
        args.push('-b', options.branch);
      }
      args.push(absolute);
      if (options.branch && !options.createBranch) args.push(options.branch);
      else if (options.startPoint) args.push(options.startPoint);
      await this.exec(args);
    });
  }

  /** Removes a worktree. Without force Git refuses when it contains changes. */
  async worktreeRemove(targetPath: string, force: boolean): Promise<void> {
    const absolute = path.resolve(targetPath);
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const args = ['worktree', 'remove'];
      if (force) args.push('--force');
      args.push(absolute);
      await this.exec(args);
    });
  }

  /** Status of another worktree (dirty/untracked check before removal). */
  async worktreeStatus(targetPath: string): Promise<PorcelainStatus> {
    const result = await this.runner.run({
      args: ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=normal'],
      cwd: targetPath,
    });
    if (result.exitCode !== 0) {
      throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
    }
    return parsePorcelainV2(result.stdout);
  }

  /** Removes stale administrative metadata for missing worktrees. */
  async worktreePrune(): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['worktree', 'prune']);
    });
  }

  async worktreeLock(targetPath: string, reason?: string): Promise<void> {
    const absolute = path.resolve(targetPath);
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const args = ['worktree', 'lock'];
      if (reason) args.push('--reason', reason);
      args.push(absolute);
      await this.exec(args);
    });
  }

  async worktreeUnlock(targetPath: string): Promise<void> {
    const absolute = path.resolve(targetPath);
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['worktree', 'unlock', absolute]);
    });
  }

  /** HEAD commit, or undefined in an unborn repository. */
  async headCommit(): Promise<string | undefined> {
    const result = await this.runner.run({ args: ['rev-parse', '--verify', 'HEAD'], cwd: this.rootPath });
    return result.exitCode === 0 ? result.stdout.toString('utf8').trim() : undefined;
  }

  /** Patch of index + working tree against HEAD for the given paths. */
  async diffAgainstHead(paths: readonly string[]): Promise<string> {
    const result = await this.exec([
      'diff',
      'HEAD',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--binary',
      '--',
      ...paths,
    ]);
    return result.stdout.toString('utf8');
  }

  /** Applies a patch to the working tree only (never stages it). */
  async applyPatch(patch: string, options: { threeWay?: boolean } = {}): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const args = ['apply', '--whitespace=nowarn'];
      if (options.threeWay) args.push('--3way');
      args.push('-');
      const result = await this.runner.run({
        args,
        cwd: this.rootPath,
        stdin: patch,
      });
      if (result.exitCode !== 0) {
        throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
      }
    });
  }

  /**
   * Applies a patch to the index only. Used for hunk-level staging (forward)
   * and unstaging (reverse).
   */
  async applyToIndex(patch: string, reverse = false): Promise<void> {
    if (!patch.trim()) throw new Error('Empty patch');
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const args = ['apply', '--cached', '--whitespace=nowarn'];
      if (reverse) args.push('--reverse');
      args.push('-');
      const result = await this.runner.run({ args, cwd: this.rootPath, stdin: patch });
      if (result.exitCode !== 0) {
        throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
      }
    });
  }

  /**
   * Discards changes for exactly the given paths.
   * - worktree: restore working tree from the index;
   * - staged: restore index AND working tree from HEAD;
   * - untracked: delete untracked files (`git clean -f`, never ignored files).
   */
  async discardPaths(paths: readonly string[], mode: 'worktree' | 'staged' | 'untracked'): Promise<void> {
    if (paths.length === 0) return;
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      if (mode === 'untracked') await this.exec(['clean', '-f', '--', ...paths]);
      else if (mode === 'staged') await this.exec(['restore', '--staged', '--worktree', '--', ...paths]);
      else await this.exec(['restore', '--', ...paths]);
    });
  }

  /** Commit history for one path, following renames. */
  async fileHistory(filePath: string, limit: number): Promise<ParsedLogEntry[]> {
    const result = await this.exec([
      'log',
      '--follow',
      `--max-count=${limit}`,
      `--format=${LOG_FORMAT}`,
      '--',
      filePath,
    ]);
    return parseLog(result.stdout);
  }

  /** Resolves any revision expression to a full commit hash. */
  async resolveCommit(ref: string): Promise<string> {
    if (!ref || ref.startsWith('-') || ref.includes('\0')) throw new Error(`Invalid revision: ${ref}`);
    const result = await this.runner.run({
      args: ['rev-parse', '--verify', `${ref}^{commit}`],
      cwd: this.rootPath,
    });
    if (result.exitCode !== 0) {
      throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
    }
    return result.stdout.toString('utf8').trim();
  }

  async isValidTagName(name: string): Promise<boolean> {
    if (!name || name.startsWith('-')) return false;
    const result = await this.runner.run({
      args: ['check-ref-format', `refs/tags/${name}`],
      cwd: this.rootPath,
    });
    return result.exitCode === 0;
  }

  /** Creates a lightweight tag, or an annotated one when a message is given. */
  async createTag(name: string, ref: string, message?: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const args = ['tag'];
      if (message) args.push('-a', name, '-m', message, ref);
      else args.push(name, ref);
      await this.exec(args);
    });
  }

  /** Moves the current branch. `hard` also resets index and working tree. */
  async reset(mode: 'soft' | 'mixed' | 'hard', ref: string): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      await this.exec(['reset', `--${mode}`, ref]);
    });
  }

  /** Changed files between any two revisions. */
  async changedFilesBetween(from: string, to: string): Promise<FileChangeEntry[]> {
    const result = await this.exec(['diff', '--name-status', '-z', '-M', from, to]);
    return parseNameStatusZ(result.stdout);
  }

  /** Line-level authorship for one path. */
  async blame(filePath: string): Promise<BlameLine[]> {
    const result = await this.exec(['blame', '--porcelain', '--', filePath]);
    return parseBlame(result.stdout);
  }

  /**
   * Network commands mutate refs, so they share the per-commonGitDir queue.
   * GIT_TERMINAL_PROMPT=0 prevents a child process from waiting forever for
   * credentials that it cannot read from a pipe.
   */
  private async runNetwork(args: string[], signal?: AbortSignal): Promise<void> {
    await this.runner.runMutation(this.identity.commonGitDir, async () => {
      const result = await this.runner.run({
        args,
        cwd: this.rootPath,
        timeoutMs: 120_000,
        env: { GIT_TERMINAL_PROMPT: '0' },
        ...(signal ? { signal } : {}),
      });
      if (result.exitCode !== 0) {
        throw new GitCommandError(classifyGitFailure(result.exitCode, result.stderr.toString('utf8')));
      }
    });
  }
}

function parseNameStatusZ(buffer: Buffer): FileChangeEntry[] {
  const fields: string[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0) {
      fields.push(buffer.subarray(start, i).toString('utf8'));
      start = i + 1;
    }
  }
  if (start < buffer.length) fields.push(buffer.subarray(start).toString('utf8'));

  const entries: FileChangeEntry[] = [];
  let i = 0;
  while (i < fields.length) {
    const status = fields[i++] ?? '';
    if (!status) continue;
    const letter = status.charAt(0);
    if (letter === 'R' || letter === 'C') {
      const oldPath = fields[i++] ?? '';
      const newPath = fields[i++] ?? '';
      const entry: FileChangeEntry = { path: newPath, status: letter };
      if (oldPath) entry.originalPath = oldPath;
      entries.push(entry);
    } else {
      const filePath = fields[i++] ?? '';
      if (filePath) entries.push({ path: filePath, status: letter });
    }
  }
  return entries;
}
