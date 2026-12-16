import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { GitFixture } from './fixture';
import { GitRunner } from '../../src/git/gitRunner';
import { detectRepositoryKind, resolveRepositoryIdentity } from '../../src/git/identity';
import { GitRepository } from '../../src/git/gitRepository';
import { makeRepositoryId } from '../../src/domain/repository/repositoryId';
import { parsePorcelainV2 } from '../../src/git/parsers/porcelainV2';
import { parseLog, LOG_FORMAT } from '../../src/git/parsers/log';
import { parseForEachRef, FOR_EACH_REF_FORMAT } from '../../src/git/parsers/forEachRef';
import { classifyGitFailure } from '../../src/git/gitError';
import { EMPTY_TREE_HASH } from '../../src/domain/commit/emptyTree';
import { buildPatchWithHunks, rebuildHunkWithLines, splitUnifiedDiff } from '../../src/git/parsers/unifiedDiff';
import { formatCommandRecord } from '../../src/git/diagnostics';

const fixtures: GitFixture[] = [];
const extraDirs: string[] = [];

function fixture(): GitFixture {
  const created = new GitFixture();
  fixtures.push(created);
  return created;
}

afterEach(() => {
  while (fixtures.length > 0) fixtures.pop()?.cleanup();
  while (extraDirs.length > 0) rmSync(extraDirs.pop() as string, { recursive: true, force: true });
});

const runner = new GitRunner('git');

describe('repository identity', () => {
  it('resolves root, git dir and common dir for a normal repository', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    const identity = await resolveRepositoryIdentity(runner, repo.dir);
    const expectedRoot = realpathSync.native(repo.dir);
    const expectedGitDir = realpathSync.native(path.join(repo.dir, '.git'));
    expect(identity.rootPath).toBe(expectedRoot);
    expect(identity.gitDir).toBe(expectedGitDir);
    expect(identity.commonGitDir).toBe(expectedGitDir);
  });

  it('distinguishes linked worktrees: separate gitDir, shared commonGitDir', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    const parent = mkdtempSync(path.join(tmpdir(), 'ideagit-wt-'));
    extraDirs.push(parent);
    const worktreePath = path.join(parent, 'linked');
    repo.git('worktree', 'add', '-b', 'feature', worktreePath);

    const mainIdentity = await resolveRepositoryIdentity(runner, repo.dir);
    const linkedIdentity = await resolveRepositoryIdentity(runner, worktreePath);
    expect(linkedIdentity.commonGitDir).toBe(mainIdentity.commonGitDir);
    expect(linkedIdentity.gitDir).not.toBe(linkedIdentity.commonGitDir);
    expect(linkedIdentity.gitDir).toContain(`${path.sep}worktrees${path.sep}`);
    expect(linkedIdentity.rootPath).toBe(realpathSync.native(worktreePath));
  });

  it('fails clearly outside a repository', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ideagit-norepo-'));
    extraDirs.push(dir);
    await expect(resolveRepositoryIdentity(runner, dir)).rejects.toThrow(/Not a Git repository/);
  });
});

describe('real git output through the parsers', () => {
  it('parses porcelain v2 with staged, unstaged, untracked, ignored, renamed and deleted files', async () => {
    const repo = fixture();
    repo.write('committed.txt', 'v1');
    repo.write('to-delete.txt', 'delete me');
    repo.write('to-rename.txt', 'rename me');
    repo.commit('base');

    repo.write('committed.txt', 'v2');
    repo.git('add', 'committed.txt');
    repo.write('committed.txt', 'v3');
    repo.write('untracked file with spaces.txt', 'new');
    repo.write('.gitignore', 'ignored.log\n');
    repo.write('ignored.log', 'ignore');
    repo.git('mv', 'to-rename.txt', 'renamed.txt');
    repo.git('rm', 'to-delete.txt');

    const result = await runner.run({ args: ['status', '--porcelain=v2', '-z', '--branch', '--ignored'], cwd: repo.dir });
    expect(result.exitCode).toBe(0);
    const status = parsePorcelainV2(result.stdout);

    expect(status.branch.head).toBe('main');
    const byPath = new Map(status.changes.map((change) => [change.path, change]));
    expect(byPath.get('committed.txt')).toMatchObject({ indexStatus: 'modified', worktreeStatus: 'modified' });
    expect(byPath.get('untracked file with spaces.txt')).toMatchObject({ untracked: true });
    expect(byPath.get('ignored.log')).toMatchObject({ ignored: true });
    expect(byPath.get('renamed.txt')).toMatchObject({ indexStatus: 'renamed', originalPath: 'to-rename.txt' });
    expect(byPath.get('to-delete.txt')).toMatchObject({ indexStatus: 'deleted' });
  });

  it('parses log records with merge parents and decorations', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    repo.git('checkout', '-b', 'feature');
    repo.write('b.txt', 'b');
    repo.commit('feature work');
    repo.git('checkout', 'main');
    repo.write('c.txt', 'c');
    repo.commit('main work');
    repo.git('merge', '--no-ff', 'feature', '-m', 'merge feature');

    const result = await runner.run({ args: ['log', `--format=${LOG_FORMAT}`], cwd: repo.dir });
    const entries = parseLog(result.stdout);
    expect(entries.length).toBeGreaterThanOrEqual(4);
    const merge = entries[0];
    expect(merge?.message.split('\n')[0]).toBe('merge feature');
    expect(merge?.parents).toHaveLength(2);
    expect(entries.some((entry) => entry.decorations.some((d) => d.includes('main')))).toBe(true);
  });

  it('parses for-each-ref with upstream info', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    repo.git('branch', 'feature');

    const result = await runner.run({ args: ['for-each-ref', `--format=${FOR_EACH_REF_FORMAT}`], cwd: repo.dir });
    const refs = parseForEachRef(result.stdout);
    const names = refs.map((ref) => ref.name);
    expect(names).toContain('refs/heads/main');
    expect(names).toContain('refs/heads/feature');
    expect(refs.find((ref) => ref.name === 'refs/heads/main')?.isHead).toBe(true);
  });

  it('handles an unborn repository (no commits yet)', async () => {
    const repo = fixture();
    const status = await runner.run({ args: ['status', '--porcelain=v2', '-z', '--branch'], cwd: repo.dir });
    const parsed = parsePorcelainV2(status.stdout);
    expect(parsed.branch.head).toBe('main');
    expect(parsed.branch.oid).toBe('(initial)');

    const log = await runner.run({ args: ['log', `--format=${LOG_FORMAT}`], cwd: repo.dir });
    expect(log.exitCode).not.toBe(0);
    expect(parseLog(log.stdout)).toEqual([]);
  });

  it('reports detached HEAD in porcelain output', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    const hash = repo.commit('first');
    repo.git('checkout', hash);
    const status = await runner.run({ args: ['status', '--porcelain=v2', '-z', '--branch'], cwd: repo.dir });
    expect(parsePorcelainV2(status.stdout).branch.head).toBe('(detached)');
  });

  it('reports merge conflicts as unmerged entries', async () => {
    const repo = fixture();
    repo.write('conflict.txt', 'base\n');
    repo.commit('base');
    repo.git('checkout', '-b', 'feature');
    repo.write('conflict.txt', 'feature\n');
    repo.commit('feature');
    repo.git('checkout', 'main');
    repo.write('conflict.txt', 'main\n');
    repo.commit('main');
    try {
      repo.git('merge', 'feature');
    } catch {
      // merge exits non-zero on conflict
    }
    const status = await runner.run({ args: ['status', '--porcelain=v2', '-z', '--branch'], cwd: repo.dir });
    const parsed = parsePorcelainV2(status.stdout);
    expect(parsed.changes.find((change) => change.path === 'conflict.txt')?.conflicted).toBe(true);
  });
});

describe('GitRepository (CLI port)', () => {
  async function cliRepository(repo: GitFixture): Promise<GitRepository> {
    const resolved = await resolveRepositoryIdentity(runner, repo.dir);
    const kind = await detectRepositoryKind(runner, resolved);
    return new GitRepository(
      { ...resolved, kind, repoId: makeRepositoryId(resolved.commonGitDir, resolved.gitDir) },
      runner,
    );
  }

  function seedHistory(repo: GitFixture): string[] {
    const hashes: string[] = [];
    for (const [index, name] of ['alpha', 'beta', 'gamma', 'delta'].entries()) {
      repo.write(`file-${name}.txt`, `${name}\n`);
      hashes.push(repo.commit(`commit ${name} #${index}`));
    }
    return hashes;
  }

  it('pages the log and applies message, author and branch filters', async () => {
    const repo = fixture();
    seedHistory(repo);
    const git = await cliRepository(repo);

    const firstPage = await git.logPage({}, 0, 2);
    const secondPage = await git.logPage({}, 2, 2);
    expect(firstPage).toHaveLength(2);
    expect(secondPage).toHaveLength(2);
    expect(firstPage[0]?.hash).not.toBe(secondPage[0]?.hash);

    expect(await git.logPage({ text: 'gamma' }, 0, 10)).toHaveLength(1);
    expect(await git.logPage({ author: 'Test User' }, 0, 10)).toHaveLength(4);
    expect(await git.logPage({ author: 'Nobody' }, 0, 10)).toHaveLength(0);
    expect(await git.logPage({ branch: 'main' }, 0, 10)).toHaveLength(4);
    expect(await git.logPage({ branch: 'does-not-exist' }, 0, 10)).toHaveLength(0);
  });

  it('returns the full commit message body from showCommit', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('subject line\n\nbody paragraph\nsecond line');
    const git = await cliRepository(repo);
    const head = repo.git('rev-parse', 'HEAD');
    const commit = await git.showCommit(head);
    expect(commit?.message).toContain('subject line');
    expect(commit?.message).toContain('body paragraph');
    expect(commit?.message).toContain('second line');
  });

  it('lists changed files, including renames, and produces a patch', async () => {
    const repo = fixture();
    repo.write('keep.txt', 'keep\n');
    repo.write('old-name.txt', 'content\n');
    repo.commit('base');
    const base = repo.git('rev-parse', 'HEAD');

    repo.git('mv', 'old-name.txt', 'new-name.txt');
    repo.write('keep.txt', 'keep changed\n');
    repo.write('added.txt', 'added\n');
    repo.commit('changes');
    const head = repo.git('rev-parse', 'HEAD');

    const git = await cliRepository(repo);
    const files = await git.changedFiles(base, head);
    const paths = files.map((file) => `${file.status}:${file.originalPath ?? ''}->${file.path}`);
    expect(paths).toContain('M:->keep.txt');
    expect(paths).toContain('A:->added.txt');
    expect(paths.some((entry) => entry.startsWith('R:old-name.txt->new-name.txt'))).toBe(true);

    const patch = await git.diffPatch(base, head, 'keep.txt');
    expect(patch).toContain('keep.txt');
    expect(patch).toContain('+keep changed');
  });

  it('reads file contents at a revision and handles root commits', async () => {
    const repo = fixture();
    repo.write('dir/with space.txt', 'first content\n');
    const root = repo.commit('root commit');
    repo.write('dir/with space.txt', 'second content\n');
    repo.commit('second commit');

    const git = await cliRepository(repo);
    expect((await git.showFile(root, 'dir/with space.txt')).toString('utf8')).toBe('first content\n');
    expect((await git.showFile('HEAD', 'dir/with space.txt')).toString('utf8')).toBe('second content\n');

    const files = await git.changedFiles(EMPTY_TREE_HASH, root);
    expect(files).toEqual([{ path: 'dir/with space.txt', status: 'A' }]);
  });

  it('detects merge conflict operation state', async () => {
    const repo = fixture();
    repo.write('conflict.txt', 'base\n');
    repo.commit('base');
    repo.git('checkout', '-b', 'feature');
    repo.write('conflict.txt', 'feature\n');
    repo.commit('feature');
    repo.git('checkout', 'main');
    repo.write('conflict.txt', 'main\n');
    repo.commit('main');
    try {
      repo.git('merge', 'feature');
    } catch {
      // conflict is expected
    }
    const git = await cliRepository(repo);
    const operation = await git.operationState();
    expect(operation.kind).toBe('merge');
    if (operation.kind === 'merge') expect(operation.conflicts).toBeGreaterThan(0);
  });

  it('lists linked worktrees through the CLI port', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    const parent = mkdtempSync(path.join(tmpdir(), 'ideagit-cli-wt-'));
    extraDirs.push(parent);
    const worktreePath = path.join(parent, 'linked');
    repo.git('worktree', 'add', '-b', 'feature', worktreePath);

    const git = await cliRepository(repo);
    const worktrees = await git.worktrees();
    expect(worktrees).toHaveLength(2);
    expect(worktrees[0]?.bare).toBe(false);
    expect(worktrees.some((worktree) => worktree.path === realpathSync.native(worktreePath))).toBe(true);
  });

  it('reports refs and remotes', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    repo.git('branch', 'feature');
    repo.git('remote', 'add', 'origin', 'https://example.com/repo.git');

    const git = await cliRepository(repo);
    const refs = await git.refs();
    expect(refs.map((ref) => ref.shortName)).toEqual(expect.arrayContaining(['main', 'feature']));
    expect(await git.remotes()).toEqual(['origin']);
  });

  it('creates branches and checks out revisions through the mutation queue', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    const first = repo.commit('first');
    repo.write('b.txt', 'b');
    repo.commit('second');

    const git = await cliRepository(repo);
    expect(await git.isValidBranchName('feature/good')).toBe(true);
    expect(await git.isValidBranchName('bad name')).toBe(false);
    expect(await git.isValidBranchName('--upload-pack=evil')).toBe(false);

    await git.createBranch('feature/good', first);
    expect(repo.git('rev-parse', 'feature/good')).toBe(first);

    await git.checkoutCommit(first);
    expect(repo.git('rev-parse', 'HEAD')).toBe(first);
    expect(repo.git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
  });

  it('produces index, working tree and untracked diffs and reads revision contents', async () => {    const repo = fixture();
    repo.write('tracked.txt', 'one\n');
    repo.commit('base');

    repo.write('tracked.txt', 'two\n');
    repo.git('add', 'tracked.txt');
    repo.write('tracked.txt', 'three\n');
    repo.write('brand new.txt', 'hello\n');

    const git = await cliRepository(repo);
    expect(await git.diffIndexToHead(['tracked.txt'])).toContain('+two');
    expect(await git.diffWorkingTree(['tracked.txt'])).toContain('+three');

    const untracked = await git.diffUntracked('brand new.txt');
    expect(untracked).toContain('brand new.txt');
    expect(untracked).toContain('+hello');

    expect((await git.showRevisionFile('HEAD', 'tracked.txt')).toString('utf8')).toBe('one\n');
    expect((await git.showRevisionFile('INDEX', 'tracked.txt')).toString('utf8')).toBe('two\n');
  });

  it('stages and unstages exactly the given paths', async () => {
    const repo = fixture();
    repo.write('one.txt', 'one\n');
    repo.write('two.txt', 'two\n');
    repo.commit('base');

    repo.write('one.txt', 'one changed\n');
    repo.write('two.txt', 'two changed\n');
    repo.write('fresh.txt', 'fresh\n');

    const git = await cliRepository(repo);
    await git.stage(['one.txt', 'fresh.txt']);
    let status = repo.gitRaw('status', '--porcelain').toString('utf8');
    expect(status).toContain('M  one.txt');
    expect(status).toContain('A  fresh.txt');
    expect(status).toContain(' M two.txt');

    await git.unstage(['one.txt', 'fresh.txt']);
    status = repo.gitRaw('status', '--porcelain').toString('utf8');
    expect(status).toContain(' M one.txt');
    expect(status).toContain('?? fresh.txt');
    expect(status).toContain(' M two.txt');
  });

  it('commits the index and keeps staged changes when a hook rejects', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a\n');
    repo.commit('base');
    repo.write('a.txt', 'b\n');
    repo.git('add', 'a.txt');
    repo.write('b.txt', 'unstaged\n');

    const hookPath = path.join(repo.dir, '.git', 'hooks', 'pre-commit');
    repo.write('.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n');
    chmodSync(hookPath, 0o755);

    const git = await cliRepository(repo);
    await expect(git.commit('rejected')).rejects.toThrow();

    // Index and working tree are untouched by a failed commit.
    const afterFailure = repo.gitRaw('status', '--porcelain').toString('utf8');
    expect(afterFailure).toContain('M  a.txt');
    expect(afterFailure).toContain('?? b.txt');
    expect(repo.git('log', '-1', '--format=%s')).toBe('base');

    rmSync(hookPath);
    await git.commit('accepted');
    expect(repo.git('log', '-1', '--format=%s')).toBe('accepted');
    // Only the index was committed; the unstaged file stays untracked.
    expect(repo.gitRaw('status', '--porcelain').toString('utf8')).toContain('?? b.txt');
  });

  it('pushes to and fetches from a real remote without forcing', async () => {    const remoteParent = mkdtempSync(path.join(tmpdir(), 'ideagit-remote-'));
    extraDirs.push(remoteParent);
    const remotePath = path.join(remoteParent, 'origin.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', remotePath], { stdio: 'ignore' });

    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    repo.git('remote', 'add', 'origin', remotePath);

    const git = await cliRepository(repo);
    await git.push('origin', 'main', { setUpstream: true });
    const pushed = execFileSync('git', ['--git-dir', remotePath, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
    expect(pushed).toBe(repo.git('rev-parse', 'main'));

    // A second clone advances the remote.
    const cloneParent = mkdtempSync(path.join(tmpdir(), 'ideagit-clone-'));
    extraDirs.push(cloneParent);
    const clonePath = path.join(cloneParent, 'clone');
    execFileSync('git', ['clone', remotePath, clonePath], { stdio: 'ignore' });
    execFileSync('git', ['-C', clonePath, 'config', 'user.name', 'Other']);
    execFileSync('git', ['-C', clonePath, 'config', 'user.email', 'other@example.com']);
    writeFileSync(path.join(clonePath, 'b.txt'), 'b');
    execFileSync('git', ['-C', clonePath, 'add', '-A']);
    execFileSync('git', ['-C', clonePath, 'commit', '-m', 'remote commit']);
    execFileSync('git', ['-C', clonePath, 'push', 'origin', 'main']);
    const remoteAdvanced = execFileSync('git', ['--git-dir', remotePath, 'rev-parse', 'main'], {
      encoding: 'utf8',
    }).trim();

    await git.fetch('origin');
    const originMain = (await git.refs()).find((ref) => ref.name === 'refs/remotes/origin/main');
    expect(originMain?.objectId).toBe(remoteAdvanced);

    // The local branch is behind: push is rejected and the remote is untouched.
    await expect(git.push('origin', 'main')).rejects.toThrow();
    const afterRejected = execFileSync('git', ['--git-dir', remotePath, 'rev-parse', 'main'], {
      encoding: 'utf8',
    }).trim();
    expect(afterRejected).toBe(remoteAdvanced);
  });

  async function setupSharedRemote(): Promise<{ repo: GitFixture; git: GitRepository; clonePath: string }> {
    const parent = mkdtempSync(path.join(tmpdir(), 'ideagit-pull-'));
    extraDirs.push(parent);
    const remotePath = path.join(parent, 'origin.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', remotePath], { stdio: 'ignore' });

    const repo = fixture();
    repo.write('shared.txt', 'base\n');
    repo.commit('base');
    repo.git('remote', 'add', 'origin', remotePath);
    const git = await cliRepository(repo);
    await git.push('origin', 'main', { setUpstream: true });

    const clonePath = path.join(parent, 'clone');
    execFileSync('git', ['clone', remotePath, clonePath], { stdio: 'ignore' });
    execFileSync('git', ['-C', clonePath, 'config', 'user.name', 'Other']);
    execFileSync('git', ['-C', clonePath, 'config', 'user.email', 'other@example.com']);
    return { repo, git, clonePath };
  }

  function cloneCommitPush(clonePath: string, file: string, content: string, message: string): void {
    writeFileSync(path.join(clonePath, file), content);
    execFileSync('git', ['-C', clonePath, 'add', '-A']);
    execFileSync('git', ['-C', clonePath, 'commit', '-m', message]);
    execFileSync('git', ['-C', clonePath, 'push', 'origin', 'main']);
  }

  it('pulls with an explicit strategy', async () => {
    const { repo, git, clonePath } = await setupSharedRemote();
    cloneCommitPush(clonePath, 'remote.txt', 'remote\n', 'remote commit');
    repo.write('local.txt', 'local\n');
    repo.commit('local commit');

    await expect(git.pull('origin', 'main', 'ff-only')).rejects.toThrow();

    await git.pull('origin', 'main', 'merge');
    // A merge commit has two parents.
    expect(repo.git('log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2);

    // Already up to date: rebase strategy is a no-op and must not fail.
    await git.pull('origin', 'main', 'rebase');
  });

  it('keeps merge state when a pull conflicts', async () => {
    const { repo, git, clonePath } = await setupSharedRemote();
    cloneCommitPush(clonePath, 'shared.txt', 'remote\n', 'remote edit');
    repo.write('shared.txt', 'local\n');
    repo.commit('local edit');

    await expect(git.pull('origin', 'main', 'merge')).rejects.toThrow();

    const operation = await git.operationState();
    expect(operation.kind).toBe('merge');
    if (operation.kind === 'merge') expect(operation.conflicts).toBeGreaterThan(0);
    expect(repo.gitRaw('status', '--porcelain').toString('utf8')).toContain('UU shared.txt');

    repo.git('merge', '--abort');
    expect((await git.operationState()).kind).toBe('idle');
  });

  async function setupMergeConflict(): Promise<{ repo: GitFixture; git: GitRepository }> {
    const repo = fixture();
    repo.write('conflict.txt', 'base\n');
    repo.commit('base');
    repo.git('checkout', '-b', 'feature');
    repo.write('conflict.txt', 'feature\n');
    repo.commit('feature');
    repo.git('checkout', 'main');
    repo.write('conflict.txt', 'main\n');
    repo.commit('main');
    try {
      repo.git('merge', 'feature');
    } catch {
      // conflict expected
    }
    const git = await cliRepository(repo);
    return { repo, git };
  }

  it('continues a merge after conflicts are staged', async () => {
    const { repo, git } = await setupMergeConflict();
    expect((await git.operationState()).kind).toBe('merge');

    repo.write('conflict.txt', 'resolved\n');
    repo.git('add', 'conflict.txt');
    await git.continueOperation('merge');

    expect((await git.operationState()).kind).toBe('idle');
    expect(repo.git('log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2);
  });

  it('aborts a merge and restores the pre-merge state', async () => {
    const { repo, git } = await setupMergeConflict();
    await git.abortOperation('merge');
    expect((await git.operationState()).kind).toBe('idle');
    expect(repo.gitRaw('status', '--porcelain').toString('utf8').trim()).toBe('');
    expect(readFileSync(path.join(repo.dir, 'conflict.txt'), 'utf8')).toBe('main\n');
  });

  it('continues a rebase after conflicts are staged', async () => {
    const repo = fixture();
    repo.write('conflict.txt', 'base\n');
    repo.commit('base');
    repo.git('checkout', '-b', 'feature');
    repo.write('conflict.txt', 'feature\n');
    repo.commit('feature');
    repo.git('checkout', 'main');
    repo.write('conflict.txt', 'main\n');
    repo.commit('main');
    repo.git('checkout', 'feature');
    try {
      repo.git('rebase', 'main');
    } catch {
      // conflict expected
    }

    const git = await cliRepository(repo);
    expect((await git.operationState()).kind).toBe('rebase');

    repo.write('conflict.txt', 'resolved\n');
    repo.git('add', 'conflict.txt');
    await git.continueOperation('rebase');
    expect((await git.operationState()).kind).toBe('idle');
  });

  it('reads unmerged stages and their contents', async () => {
    const { git } = await setupMergeConflict();
    const entries = await git.unmergedEntries('conflict.txt');
    expect(entries.map((entry) => entry.stage).sort()).toEqual([1, 2, 3]);
    expect((await git.showRevisionFile('BASE', 'conflict.txt')).toString('utf8')).toBe('base\n');
    expect((await git.showRevisionFile('OURS', 'conflict.txt')).toString('utf8')).toBe('main\n');
    expect((await git.showRevisionFile('THEIRS', 'conflict.txt')).toString('utf8')).toBe('feature\n');
  });

  it('resolves a conflict by taking one side', async () => {
    const first = await setupMergeConflict();
    await first.git.resolveConflictSide('conflict.txt', 'ours');
    expect(readFileSync(path.join(first.repo.dir, 'conflict.txt'), 'utf8')).toBe('main\n');
    expect(await first.git.unmergedEntries('conflict.txt')).toHaveLength(0);
    first.repo.git('merge', '--abort');

    const second = await setupMergeConflict();
    await second.git.resolveConflictSide('conflict.txt', 'theirs');
    expect(readFileSync(path.join(second.repo.dir, 'conflict.txt'), 'utf8')).toBe('feature\n');
    expect(await second.git.unmergedEntries('conflict.txt')).toHaveLength(0);
    second.repo.git('merge', '--abort');
  });

  it('skips the current rebase step', async () => {    const repo = fixture();
    repo.write('conflict.txt', 'base\n');
    repo.commit('base');
    repo.git('checkout', '-b', 'feature');
    repo.write('conflict.txt', 'feature\n');
    repo.commit('feature');
    repo.git('checkout', 'main');
    repo.write('conflict.txt', 'main\n');
    repo.commit('main');
    repo.git('checkout', 'feature');
    try {
      repo.git('rebase', 'main');
    } catch {
      // conflict expected
    }

    const git = await cliRepository(repo);
    expect((await git.operationState()).kind).toBe('rebase');
    await git.skipOperation('rebase');
    expect((await git.operationState()).kind).toBe('idle');
    // The skipped commit's change is not applied.
    expect(readFileSync(path.join(repo.dir, 'conflict.txt'), 'utf8')).toBe('main\n');
  });

  it('creates, lists, applies, pops and drops stashes', async () => {
    const repo = fixture();
    repo.write('tracked.txt', 'one\n');
    repo.commit('base');
    repo.write('tracked.txt', 'two\n');
    repo.write('untracked.txt', 'new\n');

    const git = await cliRepository(repo);
    await git.stashCreate('my stash', false);

    expect(repo.git('status', '--porcelain').trim()).toBe('?? untracked.txt');
    let stashes = await git.stashList();
    expect(stashes).toHaveLength(1);
    expect(stashes[0]?.message).toContain('my stash');
    expect(readFileSync(path.join(repo.dir, 'tracked.txt'), 'utf8')).toBe('one\n');

    const selector = stashes[0]?.selector as string;
    await git.stashApply(selector);
    expect(readFileSync(path.join(repo.dir, 'tracked.txt'), 'utf8')).toBe('two\n');
    // Apply keeps the stash.
    expect(await git.stashList()).toHaveLength(1);

    repo.git('checkout', '--', 'tracked.txt');
    await git.stashPop(selector);
    expect(await git.stashList()).toHaveLength(0);
    expect(readFileSync(path.join(repo.dir, 'tracked.txt'), 'utf8')).toBe('two\n');

    repo.write('tracked.txt', 'three\n');
    await git.stashCreate('to drop', false);
    stashes = await git.stashList();
    await git.stashDrop(stashes[0]?.selector as string);
    expect(await git.stashList()).toHaveLength(0);

    // Untracked files can be included explicitly.
    repo.write('only-untracked.txt', 'u\n');
    await git.stashCreate('untracked stash', true);
    expect(repo.git('status', '--porcelain').trim()).toBe('');
    stashes = await git.stashList();
    await git.stashApply(stashes[0]?.selector as string);
    expect(readFileSync(path.join(repo.dir, 'only-untracked.txt'), 'utf8')).toBe('u\n');
  });

  it('adds, inspects and removes worktrees without force', async () => {    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    const parent = mkdtempSync(path.join(tmpdir(), 'ideagit-wt-life-'));
    extraDirs.push(parent);
    const worktreePath = path.join(parent, 'wt');

    const git = await cliRepository(repo);
    await git.worktreeAdd(worktreePath, { branch: 'feature', createBranch: true, startPoint: 'HEAD' });
    const worktrees = await git.worktrees();
    expect(worktrees).toHaveLength(2);
    expect(worktrees.some((worktree) => worktree.branch === 'refs/heads/feature')).toBe(true);

    // A dirty worktree cannot be removed without --force.
    writeFileSync(path.join(worktreePath, 'dirty.txt'), 'dirty\n');
    expect((await git.worktreeStatus(worktreePath)).changes.length).toBeGreaterThan(0);
    await expect(git.worktreeRemove(worktreePath, false)).rejects.toThrow();

    // The Git port supports force for advanced callers; the UI never exposes it.
    await git.worktreeRemove(worktreePath, true);
    expect(await git.worktrees()).toHaveLength(1);
  });

  it('locks, unlocks and prunes worktrees', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    const parent = mkdtempSync(path.join(tmpdir(), 'ideagit-wt-prune-'));
    extraDirs.push(parent);
    const worktreePath = path.join(parent, 'wt');

    const git = await cliRepository(repo);
    await git.worktreeAdd(worktreePath, { branch: 'feature', createBranch: true, startPoint: 'HEAD' });
    const canonicalPath = realpathSync.native(worktreePath);

    await git.worktreeLock(worktreePath, 'in use');
    let list = await git.worktrees();
    expect(list.find((worktree) => worktree.path === canonicalPath)?.locked).toBe(true);

    await git.worktreeUnlock(worktreePath);
    list = await git.worktrees();
    expect(list.find((worktree) => worktree.path === canonicalPath)?.locked).toBe(false);

    // A manually deleted worktree leaves stale metadata that prune removes.
    rmSync(worktreePath, { recursive: true, force: true });
    await git.worktreePrune();
    expect((await git.worktrees()).some((worktree) => worktree.path === canonicalPath)).toBe(false);
  });

  it('keeps the stash when applying it conflicts', async () => {
    const repo = fixture();
    repo.write('tracked.txt', 'one\n');
    repo.commit('base');
    repo.write('tracked.txt', 'stashed\n');

    const git = await cliRepository(repo);
    await git.stashCreate('conflict stash', false);
    repo.write('tracked.txt', 'different\n');

    const selector = (await git.stashList())[0]?.selector as string;
    await expect(git.stashApply(selector)).rejects.toThrow();
    // Git keeps the stash entry on a conflicting apply.
    expect(await git.stashList()).toHaveLength(1);
    repo.git('checkout', '--', 'tracked.txt');
  });

  it('creates and applies shelf patches against HEAD', async () => {
    const repo = fixture();
    repo.write('a.txt', 'one\n');
    repo.commit('base');
    repo.write('a.txt', 'two\n');
    repo.write('b.txt', 'new\n');
    repo.git('add', 'b.txt');

    const git = await cliRepository(repo);
    expect(await git.headCommit()).toBe(repo.git('rev-parse', 'HEAD'));

    const patch = await git.diffAgainstHead(['a.txt', 'b.txt']);
    expect(patch).toContain('+two');
    expect(patch).toContain('+new');

    repo.git('reset', '--hard', 'HEAD');
    expect(readFileSync(path.join(repo.dir, 'a.txt'), 'utf8')).toBe('one\n');

    await git.applyPatch(patch);
    expect(readFileSync(path.join(repo.dir, 'a.txt'), 'utf8')).toBe('two\n');
    expect(readFileSync(path.join(repo.dir, 'b.txt'), 'utf8')).toBe('new\n');

    // Applying a patch touches the working tree only, never the index.
    const status = repo.gitRaw('status', '--porcelain').toString('utf8');
    expect(status).toContain(' M a.txt');
    expect(status).toContain('?? b.txt');
  });

  it('creates, checks out, renames and deletes branches with merge checks', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    const git = await cliRepository(repo);

    await git.checkoutBranch('feature', true);
    expect(repo.git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature');
    repo.write('b.txt', 'b');
    repo.commit('feature work');

    await git.checkoutBranch('main');
    expect(repo.git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(await git.isBranchMerged('feature', 'HEAD')).toBe(false);
    await expect(git.deleteBranch('feature', false)).rejects.toThrow();

    await git.renameBranch('feature', 'renamed');
    expect(repo.git('branch', '--list', 'renamed')).toContain('renamed');
    await git.deleteBranch('renamed', true);
    expect(repo.git('branch', '--list', 'renamed').trim()).toBe('');

    repo.git('branch', 'merged-branch', 'HEAD');
    expect(await git.isBranchMerged('merged-branch', 'HEAD')).toBe(true);
    await git.deleteBranch('merged-branch', false);
    expect(repo.git('branch', '--list', 'merged-branch').trim()).toBe('');
  });

  it('merges and rebases branches, keeping conflict state', async () => {
    const repo = fixture();
    repo.write('shared.txt', 'base\n');
    repo.commit('base');
    repo.git('checkout', '-b', 'feature');
    repo.write('feature.txt', 'f\n');
    repo.commit('feature work');
    repo.git('checkout', 'main');

    const git = await cliRepository(repo);
    await git.merge('feature');
    expect(existsSync(path.join(repo.dir, 'feature.txt'))).toBe(true);

    repo.git('checkout', 'main');
    repo.write('main.txt', 'm\n');
    repo.commit('main work');
    repo.git('checkout', 'feature');
    await git.rebase('main');
    expect(repo.git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature');
    expect(await git.isBranchMerged('main', 'HEAD')).toBe(true);

    // Merge conflict keeps MERGE_HEAD until aborted.
    repo.write('shared.txt', 'feature edit\n');
    repo.commit('feature edit');
    repo.git('checkout', 'main');
    repo.write('shared.txt', 'main edit\n');
    repo.commit('main edit');
    await expect(git.merge('feature')).rejects.toThrow();
    expect((await git.operationState()).kind).toBe('merge');
    repo.git('merge', '--abort');

    // Rebase conflict keeps rebase state until aborted.
    repo.git('checkout', 'feature');
    await expect(git.rebase('main')).rejects.toThrow();
    expect((await git.operationState()).kind).toBe('rebase');
    repo.git('rebase', '--abort');
  });

  it('sets and unsets branch upstream', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    const parent = mkdtempSync(path.join(tmpdir(), 'ideagit-upstream-'));
    extraDirs.push(parent);
    const remotePath = path.join(parent, 'origin.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', remotePath], { stdio: 'ignore' });
    repo.git('remote', 'add', 'origin', remotePath);
    repo.git('push', '-u', 'origin', 'main');

    const git = await cliRepository(repo);
    const upstreamOf = (): string => repo.git('for-each-ref', '--format=%(upstream:short)', 'refs/heads/main');
    expect(upstreamOf()).toBe('origin/main');

    await git.unsetBranchUpstream('main');
    expect(upstreamOf()).toBe('');

    await git.setBranchUpstream('main', 'origin/main');
    expect(upstreamOf()).toBe('origin/main');
  });

  it('follows file history across renames and blames lines', async () => {
    const repo = fixture();
    repo.write('old.txt', 'line one\n');
    repo.commit('first');
    repo.write('old.txt', 'line one\nline two\n');
    repo.commit('second');
    repo.git('mv', 'old.txt', 'new.txt');
    repo.commit('rename');

    const git = await cliRepository(repo);
    const history = await git.fileHistory('new.txt', 50);
    expect(history).toHaveLength(3);
    expect(history[0]?.message.split('\n')[0]).toBe('rename');
    // --follow finds commits from before the rename.
    expect(history.some((entry) => entry.message.startsWith('first'))).toBe(true);

    const blame = await git.blame('new.txt');
    expect(blame.map((line) => line.lineNumber)).toEqual([1, 2]);
    expect(blame[0]).toMatchObject({ author: 'Test User', content: 'line one' });
    expect(blame[1]?.content).toBe('line two');
  });

  it('resolves revisions and lists files between commits', async () => {
    const repo = fixture();
    repo.write('a.txt', 'one\n');
    repo.write('old.txt', 'x\n');
    repo.commit('first');
    const first = repo.git('rev-parse', 'HEAD');
    repo.git('mv', 'old.txt', 'new.txt');
    repo.write('a.txt', 'two\n');
    repo.commit('second');

    const git = await cliRepository(repo);
    expect(await git.resolveCommit('HEAD')).toBe(repo.git('rev-parse', 'HEAD'));
    expect(await git.resolveCommit('main')).toBe(repo.git('rev-parse', 'main'));

    const files = await git.changedFilesBetween(first, 'HEAD');
    expect(files.some((file) => file.path === 'a.txt' && file.status === 'M')).toBe(true);
    expect(
      files.some((file) => file.path === 'new.txt' && file.status === 'R' && file.originalPath === 'old.txt'),
    ).toBe(true);
  });

  it('rebases interactively with a custom todo list', async () => {
    const repo = fixture();
    repo.write('a.txt', '1\n');
    const first = repo.commit('one');
    repo.write('b.txt', '2\n');
    const second = repo.commit('two');
    repo.write('c.txt', '3\n');
    const third = repo.commit('three');

    const git = await cliRepository(repo);
    const commits = await git.commitsSince(first, 10);
    expect(commits.map((commit) => commit.hash)).toEqual([second, third]);

    const tempDir = mkdtempSync(path.join(tmpdir(), 'ideagit-ir-'));
    extraDirs.push(tempDir);
    const todoFile = path.join(tempDir, 'todo');
    const script = path.join(tempDir, 'sequence-editor.sh');
    const rewordFile = path.join(tempDir, 'reword.txt');
    writeFileSync(rewordFile, 'two reworded\n');
    writeFileSync(
      todoFile,
      [
        `pick ${second} two`,
        `exec git commit --amend --no-verify --no-edit -F '${rewordFile}'`,
        `drop ${third} three`,
      ].join('\n') + '\n',
    );
    writeFileSync(script, '#!/bin/sh\ncat "$IDEAGIT_TODO_FILE" > "$1"\n');
    chmodSync(script, 0o755);

    await git.rebaseWithSequenceEditor(first, {
      GIT_SEQUENCE_EDITOR: script,
      GIT_EDITOR: 'true',
      IDEAGIT_TODO_FILE: todoFile,
    });

    expect(repo.git('log', '--format=%s')).toBe('two reworded\none');
    expect(existsSync(path.join(repo.dir, 'c.txt'))).toBe(false);
    expect(existsSync(path.join(repo.dir, 'b.txt'))).toBe(true);
  });

  it('amends the last commit', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a\n');
    repo.commit('first');
    const before = repo.git('rev-parse', 'HEAD');
    repo.write('a.txt', 'b\n');
    repo.git('add', 'a.txt');

    const git = await cliRepository(repo);
    await git.commit('amended message', { amend: true });

    expect(repo.git('rev-parse', 'HEAD')).not.toBe(before);
    expect(repo.git('log', '-1', '--format=%s')).toBe('amended message');
    expect(repo.git('show', '--format=', '--name-only', 'HEAD')).toContain('a.txt');
  });

  it('commits with sign-off', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a\n');
    repo.git('add', '-A');
    const git = await cliRepository(repo);
    await git.commit('signed commit', { signoff: true });
    expect(repo.git('log', '-1', '--format=%B')).toContain('Signed-off-by: Test User <test@example.com>');
  });

  it('discards worktree, staged and untracked changes', async () => {
    const repo = fixture();
    repo.write('tracked.txt', 'base\n');
    repo.commit('base');
    const git = await cliRepository(repo);

    repo.write('tracked.txt', 'worktree\n');
    await git.discardPaths(['tracked.txt'], 'worktree');
    expect(readFileSync(path.join(repo.dir, 'tracked.txt'), 'utf8')).toBe('base\n');

    repo.write('tracked.txt', 'staged\n');
    repo.git('add', 'tracked.txt');
    repo.write('tracked.txt', 'staged and unstaged\n');
    await git.discardPaths(['tracked.txt'], 'staged');
    expect(readFileSync(path.join(repo.dir, 'tracked.txt'), 'utf8')).toBe('base\n');
    expect(repo.gitRaw('status', '--porcelain').toString('utf8').trim()).toBe('');

    repo.write('new.txt', 'new\n');
    await git.discardPaths(['new.txt'], 'untracked');
    expect(existsSync(path.join(repo.dir, 'new.txt'))).toBe(false);
  });

  it('stages and unstages a single hunk', async () => {
    const repo = fixture();
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    repo.write('file.txt', lines.join('\n') + '\n');
    repo.commit('base');
    lines[1] = 'line 2 changed';
    lines[17] = 'line 18 changed';
    repo.write('file.txt', lines.join('\n') + '\n');

    const git = await cliRepository(repo);
    const patch = await git.diffWorkingTree(['file.txt']);
    const file = splitUnifiedDiff(patch)[0]!;
    expect(file.hunks).toHaveLength(2);

    // Stage only the second hunk.
    await git.applyToIndex(buildPatchWithHunks(file, [1]));
    const staged = await git.diffIndexToHead(['file.txt']);
    expect(staged).toContain('line 18 changed');
    expect(staged).not.toContain('line 2 changed');
    const remaining = await git.diffWorkingTree(['file.txt']);
    expect(remaining).toContain('line 2 changed');
    expect(remaining).not.toContain('line 18 changed');

    // Unstage that same hunk by applying the index patch in reverse.
    const stagedFile = splitUnifiedDiff(staged)[0]!;
    await git.applyToIndex(buildPatchWithHunks(stagedFile, [0]), true);
    expect(await git.diffIndexToHead(['file.txt'])).toBe('');
  });

  it('creates tags and resets the current branch with the requested mode', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a\n');
    const first = repo.commit('first');
    repo.write('a.txt', 'b\n');
    repo.commit('second');

    const git = await cliRepository(repo);
    expect(await git.isValidTagName('v1.0')).toBe(true);
    expect(await git.isValidTagName('bad tag')).toBe(false);
    expect(await git.isValidTagName('-danger')).toBe(false);

    await git.createTag('v1.0', first);
    expect(repo.git('rev-parse', 'v1.0')).toBe(first);
    await git.createTag('v2.0', first, 'annotated tag');
    expect(repo.git('tag', '-n', 'v2.0')).toContain('annotated tag');

    repo.write('a.txt', 'c\n');
    await git.reset('soft', first);
    expect(repo.git('rev-parse', 'HEAD')).toBe(first);
    expect(readFileSync(path.join(repo.dir, 'a.txt'), 'utf8')).toBe('c\n');

    await git.reset('hard', first);
    expect(readFileSync(path.join(repo.dir, 'a.txt'), 'utf8')).toBe('a\n');
    expect(repo.gitRaw('status', '--porcelain').toString('utf8').trim()).toBe('');
  });
  it('checks out a remote branch as a tracking branch', async () => {
    const remoteParent = mkdtempSync(path.join(tmpdir(), 'ideagit-track-'));
    extraDirs.push(remoteParent);
    const remotePath = path.join(remoteParent, 'origin.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', remotePath], { stdio: 'ignore' });

    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    repo.git('remote', 'add', 'origin', remotePath);
    repo.git('push', '-u', 'origin', 'main');
    repo.git('push', 'origin', 'main:refs/heads/feature/remote');

    const git = await cliRepository(repo);
    await git.fetch('origin');
    expect(await git.localBranchExists('feature/remote')).toBe(false);

    await git.checkoutTrackingBranch('feature/remote', 'origin/feature/remote');
    expect(repo.git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/remote');
    expect(repo.git('for-each-ref', '--format=%(upstream:short)', 'refs/heads/feature/remote')).toBe(
      'origin/feature/remote',
    );
    expect(await git.localBranchExists('feature/remote')).toBe(true);
  });
  it('reads Git config values', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.commit('first');
    const git = await cliRepository(repo);
    expect(await git.getConfig('commit.template')).toBeUndefined();
    repo.git('config', 'commit.template', '.gitmessage');
    expect(await git.getConfig('commit.template')).toBe('.gitmessage');
  });
  it('commits with an author override', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a');
    repo.git('add', '-A');
    const git = await cliRepository(repo);
    await git.commit('authored', { author: 'Other Person <other@example.com>' });
    expect(repo.git('log', '-1', '--format=%an <%ae>')).toBe('Other Person <other@example.com>');
  });
  it('stages a single line inside a hunk', async () => {
    const repo = fixture();
    const lines = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`);
    repo.write('file.txt', lines.join('\n') + '\n');
    repo.commit('base');
    lines[1] = 'line 2 changed';
    lines[3] = 'line 4 changed';
    repo.write('file.txt', lines.join('\n') + '\n');

    const git = await cliRepository(repo);
    const patch = await git.diffWorkingTree(['file.txt']);
    const file = splitUnifiedDiff(patch)[0]!;
    expect(file.hunks).toHaveLength(1);
    const hunk = file.hunks[0]!;
    const selected = hunk.lines.findIndex((line) => line === '+line 2 changed');
    expect(selected).toBeGreaterThanOrEqual(0);

    const rebuilt = rebuildHunkWithLines(hunk, new Set([selected]))!;
    const single = [...file.headerLines, rebuilt.header, ...rebuilt.lines].join('\n') + '\n';
    await git.applyToIndex(single);

    const staged = await git.diffIndexToHead(['file.txt']);
    expect(staged).toContain('+line 2 changed');
    expect(staged).not.toContain('+line 4 changed');
    const remaining = await git.diffWorkingTree(['file.txt']);
    expect(remaining).toContain('+line 4 changed');
    expect(remaining).not.toContain('+line 2 changed');
  });
  it('stashes only the selected paths', async () => {    const repo = fixture();
    repo.write('a.txt', 'a\n');
    repo.write('b.txt', 'b\n');
    repo.commit('base');
    repo.write('a.txt', 'a changed\n');
    repo.write('b.txt', 'b changed\n');

    const git = await cliRepository(repo);
    await git.stashCreate('partial', false, ['a.txt']);
    expect(readFileSync(path.join(repo.dir, 'a.txt'), 'utf8')).toBe('a\n');
    expect(readFileSync(path.join(repo.dir, 'b.txt'), 'utf8')).toBe('b changed\n');

    const stashes = await git.stashList();
    expect(stashes).toHaveLength(1);
    await git.stashApply(stashes[0]?.selector as string);
    expect(readFileSync(path.join(repo.dir, 'a.txt'), 'utf8')).toBe('a changed\n');
  });
  it('prunes deleted remote-tracking branches only when requested', async () => {
    // Isolate Git from the developer's global config (fetch.prune could be on).
    const originalHome = process.env.HOME;
    const originalNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
    const home = mkdtempSync(path.join(tmpdir(), 'ideagit-home-'));
    extraDirs.push(home);
    process.env.HOME = home;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    try {
      const remoteParent = mkdtempSync(path.join(tmpdir(), 'ideagit-prune-'));
      extraDirs.push(remoteParent);
      const remotePath = path.join(remoteParent, 'origin.git');
      execFileSync('git', ['init', '--bare', '-b', 'main', remotePath], { stdio: 'ignore' });

      const repo = fixture();
      repo.write('a.txt', 'a');
      repo.commit('first');
      repo.git('remote', 'add', 'origin', remotePath);
      repo.git('push', '-u', 'origin', 'main');
      repo.git('branch', 'feature');
      repo.git('push', 'origin', 'feature');

      const git = await cliRepository(repo);
      const hasFeature = async (): Promise<boolean> =>
        (await git.refs()).some((ref) => ref.name === 'refs/remotes/origin/feature');

      await git.fetch('origin');
      expect(await hasFeature()).toBe(true);

      // Delete the branch on the remote directly: `git push --delete` also removes
      // the local remote-tracking ref, which would defeat the test.
      execFileSync('git', ['--git-dir', remotePath, 'branch', '-D', 'feature'], { stdio: 'ignore' });
      await git.fetch('origin');
      expect(await hasFeature()).toBe(true);

      await git.fetch('origin', undefined, true);
      expect(await hasFeature()).toBe(false);
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = originalNoSystem;
    }
  });
  it('reads stash files and patch', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a\n');
    repo.commit('base');
    repo.write('a.txt', 'a changed\n');
    repo.write('b.txt', 'new\n');

    const git = await cliRepository(repo);
    await git.stashCreate('inspect me', false);
    const selector = (await git.stashList())[0]?.selector as string;

    const files = await git.stashFiles(selector);
    expect(files.map((file) => file.path)).toContain('a.txt');
    const patch = await git.stashPatch(selector);
    expect(patch).toContain('+a changed');
  });
  it('applies a patch with a 3-way merge when the file moved on', async () => {
    const repo = fixture();
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    repo.write('file.txt', lines.join('\n') + '\n');
    repo.commit('base');

    const modified = [...lines];
    modified[1] = 'line 2 changed';
    repo.write('file.txt', modified.join('\n') + '\n');

    const git = await cliRepository(repo);
    const patch = await git.diffAgainstHead(['file.txt']);

    repo.git('checkout', '--', 'file.txt');
    const other = [...lines];
    other[17] = 'line 18 changed';
    repo.write('file.txt', other.join('\n') + '\n');
    repo.commit('later change');

    await git.applyPatch(patch, { threeWay: true });
    const content = readFileSync(path.join(repo.dir, 'file.txt'), 'utf8');
    expect(content).toContain('line 2 changed');
    expect(content).toContain('line 18 changed');
  });
  it('applies a single file from a stash', async () => {
    const repo = fixture();
    repo.write('a.txt', 'a\n');
    repo.write('b.txt', 'b\n');
    repo.commit('base');
    repo.write('a.txt', 'a changed\n');
    repo.write('b.txt', 'b changed\n');

    const git = await cliRepository(repo);
    await git.stashCreate('one file', false);
    const selector = (await git.stashList())[0]?.selector as string;

    const patch = await git.stashFilePatch(selector, 'a.txt');
    expect(patch).toContain('+a changed');
    await git.applyPatch(patch);

    expect(readFileSync(path.join(repo.dir, 'a.txt'), 'utf8')).toBe('a changed\n');
    expect(readFileSync(path.join(repo.dir, 'b.txt'), 'utf8')).toBe('b\n');
    expect(await git.stashList()).toHaveLength(1);
  });
});

describe('GitRunner', () => {
  it('captures exit code, stdout, stderr and duration', async () => {
    const repo = fixture();
    const result = await runner.run({ args: ['rev-parse', '--is-inside-work-tree'], cwd: repo.dir });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString('utf8').trim()).toBe('true');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.cancelled).toBe(false);
    expect(result.timedOut).toBe(false);
  });

  it('serializes mutations per common git dir', async () => {
    const order: string[] = [];
    const task = (name: string, delay: number) => () =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          order.push(name);
          resolve();
        }, delay);
      });
    await Promise.all([
      runner.runMutation('key-a', task('slow', 40)),
      runner.runMutation('key-a', task('fast', 0)),
      runner.runMutation('key-b', task('other', 0)),
    ]);
    expect(order.indexOf('slow')).toBeLessThan(order.indexOf('fast'));
    expect(order).toContain('other');
  });

  it('marks aborted commands as cancelled', async () => {
    const repo = fixture();
    const controller = new AbortController();
    controller.abort();
    const result = await runner.run({
      args: ['log', '--all'],
      cwd: repo.dir,
      signal: controller.signal,
    });
    expect(result.cancelled).toBe(true);
  });

  it('classifies failures from real git stderr', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ideagit-notrepo-'));
    extraDirs.push(dir);
    writeFileSync(path.join(dir, 'x.txt'), 'x');
    const result = await runner.run({ args: ['status'], cwd: dir });
    expect(result.exitCode).not.toBe(0);
    const failure = classifyGitFailure(result.exitCode, result.stderr.toString('utf8'));
    expect(failure.category).toBe('not-repository');
  });

  it('keeps a bounded, content-free command history', async () => {
    const repo = fixture();
    const localRunner = new GitRunner('git');
    await localRunner.run({ args: ['rev-parse', '--is-inside-work-tree'], cwd: repo.dir });
    await localRunner.run({ args: ['commit', '-m', 'secret message'], cwd: repo.dir });

    const history = localRunner.getHistory();
    expect(history).toHaveLength(2);
    expect(history[0]?.args).toContain('rev-parse');
    // Only metadata is stored, never output or stdin.
    expect(history[0]).not.toHaveProperty('stdout');
    expect(history[0]).not.toHaveProperty('stderr');
    // The commit message is redacted at display time.
    expect(formatCommandRecord(history[1]!, 1)).not.toContain('secret message');
  });
});
