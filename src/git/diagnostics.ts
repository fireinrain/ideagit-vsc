import type { GitCommandRecord } from './gitRunner';

const URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCP_LIKE = /^[^@\s]+@[^:\s]+:/;

/**
 * Removes potentially sensitive values from recorded argv before display:
 * commit messages, user search filters and remote URLs (which may embed
 * credentials). stdin and environment are never recorded at all.
 */
export function sanitizeGitArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '-m' || arg === '--message') {
      out.push(arg, '<message>');
      i++;
      continue;
    }
    if (arg.startsWith('--message=')) {
      out.push('--message=<message>');
      continue;
    }
    if (arg.startsWith('--grep=')) {
      out.push('--grep=<filter>');
      continue;
    }
    if (arg.startsWith('--author=')) {
      out.push('--author=<filter>');
      continue;
    }
    if (URL_PATTERN.test(arg) || SCP_LIKE.test(arg)) {
      out.push('<url>');
      continue;
    }
    out.push(arg);
  }
  return out;
}

export function formatCommandRecord(record: GitCommandRecord, index: number): string {
  const flags = [record.cancelled ? 'cancelled' : undefined, record.timedOut ? 'timedOut' : undefined]
    .filter((flag): flag is string => Boolean(flag))
    .join(' ');
  return `${index + 1}. exit=${record.exitCode} ${record.durationMs}ms${flags ? ` ${flags}` : ''}  ${sanitizeGitArgs(record.args).join(' ')}`;
}
