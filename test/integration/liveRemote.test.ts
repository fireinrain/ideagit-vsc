import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { GitRunner } from '../../src/git/gitRunner';
import { detectRepositoryKind, resolveRepositoryIdentity } from '../../src/git/identity';
import { GitRepository } from '../../src/git/gitRepository';
import { makeRepositoryId } from '../../src/domain/repository/repositoryId';

/**
 * Opt-in test against the shared test remote. It is skipped by default so the
 * normal suite stays offline and deterministic. Run with:
 *
 *   IDEAGIT_LIVE_REMOTE=1 npm test -- liveRemote
 *
 * Optional: IDEAGIT_TEST_REMOTE (repository URL), IDEAGIT_TEST_PROXY
 * (SOCKS/HTTP proxy). A unique branch is pushed and deleted in `finally`, so
 * the remote can be reused safely.
 */
const LIVE = process.env.IDEAGIT_LIVE_REMOTE === '1';
const REMOTE = process.env.IDEAGIT_TEST_REMOTE ?? 'https://github.com/fireinrain/ideagit-vsc-test.git';
const PROXY = process.env.IDEAGIT_TEST_PROXY ?? 'socks5h://127.0.0.1:7890';

if (LIVE && !process.env.https_proxy && !process.env.HTTPS_PROXY) {
  process.env.https_proxy = PROXY;
}

const describeLive = LIVE ? describe : describe.skip;

describeLive('live remote repository', () => {
  it('pushes a unique branch, fetches it back, and deletes it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ideagit-live-'));
    const branch = `ideagit-test/${Date.now()}-${process.pid}`;
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    const runGit = (...args: string[]): string =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8', env }).trim();

    try {
      runGit('init', '-q', '-b', 'main');
      runGit('config', 'user.name', 'IdeaGit Test');
      runGit('config', 'user.email', 'test@example.com');
      writeFileSync(path.join(dir, 'remote-check.txt'), 'remote check\n');
      runGit('add', '-A');
      runGit('commit', '-qm', 'live remote check');
      runGit('checkout', '-qb', branch);
      runGit('remote', 'add', 'origin', REMOTE);

      // A pushed branch becomes the remote's default branch when the remote is
      // empty, and GitHub refuses to delete the default branch. Make sure
      // `main` exists first so the temporary branch is always deletable.
      const advertisedHeads = runGit('ls-remote', '--heads', REMOTE);
      if (!advertisedHeads.split('\n').some((line) => line.endsWith('refs/heads/main'))) {
        runGit('push', 'origin', 'main');
      }

      const resolved = await resolveRepositoryIdentity(new GitRunner('git'), dir);
      const kind = await detectRepositoryKind(new GitRunner('git'), resolved);
      const git = new GitRepository(
        { ...resolved, kind, repoId: makeRepositoryId(resolved.commonGitDir, resolved.gitDir) },
        new GitRunner('git'),
      );

      await git.push('origin', branch, { setUpstream: true });

      const advertised = runGit('ls-remote', '--heads', REMOTE, branch);
      expect(advertised).toContain(branch);
      const remoteSha = advertised.split(/\s+/)[0];
      expect(remoteSha).toMatch(/^[0-9a-f]{40}$/);

      await git.fetch('origin');
      const fetched = (await git.refs()).find((ref) => ref.name === `refs/remotes/origin/${branch}`);
      expect(fetched?.objectId).toBe(remoteSha);
    } finally {
      try {
        execFileSync('git', ['push', 'origin', '--delete', branch], { cwd: dir, env, stdio: 'ignore' });
      } catch (error) {
        // Never let a failed cleanup hide the test result, but do surface it.
        console.warn(`Failed to delete remote test branch ${branch}:`, error);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
