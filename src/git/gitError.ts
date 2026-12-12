export type GitFailureCategory =
  | 'not-found'
  | 'not-repository'
  | 'auth'
  | 'network'
  | 'conflict'
  | 'dirty-worktree'
  | 'invalid-ref'
  | 'permission'
  | 'lock'
  | 'cancelled'
  | 'timeout'
  | 'unknown';

export interface GitFailure {
  category: GitFailureCategory;
  summary: string;
  exitCode: number;
  stderr: string;
}

const CONFLICT_MARKERS = [
  'CONFLICT (',
  'Automatic merge failed',
  'needs merge',
  'unmerged',
  'You must resolve all conflicts',
];

const DIRTY_MARKERS = [
  'Your local changes to the following files would be overwritten',
  'Please commit your changes or stash them',
  'would be overwritten by checkout',
  'Your local changes would be overwritten',
];

const LOCK_MARKERS = ["index.lock'", 'Unable to create', 'File exists', 'another git process'];

/**
 * Classifies failures from exit code plus stable English markers. Localized
 * stderr is never the only signal: callers keep the raw stderr for details and
 * can consult Git operation state on top of this classification.
 */
export function classifyGitFailure(exitCode: number, stderr: string): GitFailure {
  const text = stderr.toLowerCase();
  let category: GitFailureCategory = 'unknown';

  if (exitCode === 0) {
    category = 'unknown';
  } else if (CONFLICT_MARKERS.some((m) => stderr.includes(m))) {
    category = 'conflict';
  } else if (DIRTY_MARKERS.some((m) => stderr.includes(m))) {
    category = 'dirty-worktree';
  } else if (text.includes('not a git repository')) {
    category = 'not-repository';
  } else if (text.includes('could not resolve host') || text.includes('connection refused') || text.includes('timed out')) {
    category = 'network';
  } else if (text.includes('authentication failed') || text.includes('permission denied (publickey)')) {
    category = 'auth';
  } else if (text.includes('permission denied')) {
    category = 'permission';
  } else if (LOCK_MARKERS.some((m) => stderr.includes(m) || text.includes(m.toLowerCase()))) {
    category = 'lock';
  } else if (text.includes('unknown revision') || text.includes('bad revision') || text.includes('invalid reference')) {
    category = 'invalid-ref';
  } else if (text.includes('git: command not found') || text.includes('no such file or directory: git')) {
    category = 'not-found';
  }

  return {
    category,
    summary: summarize(stderr, category),
    exitCode,
    stderr,
  };
}

function summarize(stderr: string, category: GitFailureCategory): string {
  const firstLine = stderr
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine ?? `Git failed (${category})`;
}
