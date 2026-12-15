import type { GitRunner } from './gitRunner';

export interface GitVersion {
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

export interface GitCapabilities {
  version?: GitVersion;
  /** git restore (2.23); otherwise git reset is used for unstaging. */
  restoreStaged: boolean;
  /** git worktree (2.5). */
  worktree: boolean;
  /** git pull accepts --no-autostash (2.27); otherwise the flag is omitted. */
  pullNoAutostash: boolean;
  /** git stash push accepts a pathspec (2.13). */
  stashPathspec: boolean;
}

export function parseGitVersion(output: string): GitVersion | undefined {
  const raw = output.trim();
  const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/i.exec(raw);
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: match[3] ? Number(match[3]) : 0,
    raw,
  };
}

function atLeast(version: GitVersion | undefined, major: number, minor: number): boolean {
  // Unknown version: keep features enabled; activation already fails when Git
  // is missing, and modern Git is the common case.
  if (!version) return true;
  return version.major > major || (version.major === major && version.minor >= minor);
}

export function capabilitiesFor(version: GitVersion | undefined): GitCapabilities {
  return {
    ...(version ? { version } : {}),
    restoreStaged: atLeast(version, 2, 23),
    worktree: atLeast(version, 2, 5),
    pullNoAutostash: atLeast(version, 2, 27),
    stashPathspec: atLeast(version, 2, 13),
  };
}

export async function detectGitCapabilities(runner: GitRunner, cwd: string): Promise<GitCapabilities> {
  const result = await runner.run({ args: ['--version'], cwd });
  const version = result.exitCode === 0 ? parseGitVersion(result.stdout.toString('utf8')) : undefined;
  return capabilitiesFor(version);
}
