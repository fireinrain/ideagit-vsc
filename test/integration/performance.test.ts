import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { GitFixture } from './fixture';
import { GitRunner } from '../../src/git/gitRunner';
import { detectRepositoryKind, resolveRepositoryIdentity } from '../../src/git/identity';
import { GitRepository } from '../../src/git/gitRepository';
import { makeRepositoryId } from '../../src/domain/repository/repositoryId';
import { DagLayout } from '../../src/domain/commit/dagLayout';
import { LOG_FORMAT, parseLog } from '../../src/git/parsers/log';

/** Builds a large real repository quickly with one fast-import stream. */
function createLargeRepo(mainCommits: number): GitFixture {
  const repo = new GitFixture();
  const stream: string[] = [];
  const timestamp = 1_700_000_000;

  const commit = (mark: number, branch: string, message: string, from?: number, merge?: number): void => {
    stream.push(`commit refs/heads/${branch}`);
    stream.push(`mark :${mark}`);
    stream.push(`author Test User <test@example.com> ${timestamp + mark} +0000`);
    stream.push(`committer Test User <test@example.com> ${timestamp + mark} +0000`);
    stream.push(`data ${Buffer.byteLength(message)}`);
    stream.push(message);
    if (from !== undefined) stream.push(`from :${from}`);
    if (merge !== undefined) stream.push(`merge :${merge}`);
    const content = `content ${mark}\n`;
    stream.push('M 644 inline file.txt');
    stream.push(`data ${Buffer.byteLength(content)}`);
    stream.push(content);
    stream.push('');
  };

  for (let index = 1; index <= mainCommits; index++) {
    commit(index, 'main', `commit ${index}`, index > 1 ? index - 1 : undefined);
  }

  // A side branch from the middle, merged at the end to exercise multi-parent DAGs.
  const branchPoint = Math.floor(mainCommits / 2);
  const featureBase = mainCommits + 1;
  for (let index = 0; index < 20; index++) {
    const mark = featureBase + index;
    commit(
      mark,
      'feature',
      `feature ${index + 1}`,
      index === 0 ? branchPoint : mark - 1,
    );
  }
  const mergeMark = featureBase + 20;
  commit(mergeMark, 'main', 'merge feature', mainCommits, mergeMark - 1);

  execFileSync('git', ['fast-import', '--quiet'], {
    cwd: repo.dir,
    input: stream.join('\n'),
    env: { ...process.env, HOME: repo.dir, GIT_CONFIG_NOSYSTEM: '1' },
  });
  repo.git('reset', '--hard', 'main');
  return repo;
}

async function cliRepository(repo: GitFixture): Promise<GitRepository> {
  const runner = new GitRunner('git');
  const resolved = await resolveRepositoryIdentity(runner, repo.dir);
  const kind = await detectRepositoryKind(runner, resolved);
  return new GitRepository(
    { ...resolved, kind, repoId: makeRepositoryId(resolved.commonGitDir, resolved.gitDir) },
    runner,
  );
}

/**
 * Regression guard, not a benchmark: generous budgets that only fail on
 * pathological (e.g. quadratic) regressions.
 */
describe('large repository regression', () => {
  it('keeps paging, parsing and DAG layout within budget', { timeout: 120_000 }, async () => {
    const repo = createLargeRepo(1000);
    try {
      const git = await cliRepository(repo);

      const queryStart = performance.now();
      const page = await git.logPage({}, 0, 50);
      const queryMs = performance.now() - queryStart;
      expect(page).toHaveLength(50);
      expect(queryMs).toBeLessThan(5000);

      const all = await git.logPage({}, 0, 2000);
      expect(all.length).toBeGreaterThanOrEqual(1020);
      // The merge commit has two parents (multi-parent DAG input).
      expect(all.some((commit) => commit.parents.length === 2)).toBe(true);

      const runner = new GitRunner('git');
      const raw = await runner.run({ args: ['log', `--format=${LOG_FORMAT}`], cwd: repo.dir });
      const parseStart = performance.now();
      const parsed = parseLog(raw.stdout);
      const parseMs = performance.now() - parseStart;
      expect(parsed.length).toBe(all.length);
      expect(parseMs).toBeLessThan(1000);

      const layoutStart = performance.now();
      const layout = new DagLayout();
      for (const commit of parsed) layout.push({ hash: commit.hash, parents: commit.parents });
      const layoutMs = performance.now() - layoutStart;
      expect(layoutMs).toBeLessThan(1000);
    } finally {
      repo.cleanup();
    }
  });
});
