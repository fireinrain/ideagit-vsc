import type { LogFilter } from '../domain/commit/logFilter';
import { LOG_FORMAT } from './parsers/log';

/**
 * Builds `git log` arguments for one page.
 *
 * Values coming from the webview are embedded as `--option=value` (never as a
 * separate token) and paths always follow `--`, so they cannot become options.
 */
export function buildLogArgs(filter: LogFilter, skip: number, maxEntries: number): string[] {
  const args = ['log', `--format=${LOG_FORMAT}`, `--max-count=${maxEntries}`, `--skip=${skip}`, '--date-order'];
  if (filter.text) args.push('--fixed-strings', `--grep=${filter.text}`);
  if (filter.author) args.push(`--author=${filter.author}`);
  if (filter.hideMerges) args.push('--no-merges');
  if (filter.branch && !filter.branch.startsWith('-') && !filter.branch.includes('\0')) {
    args.push(filter.branch);
  }
  if (filter.path) args.push('--', filter.path);
  return args;
}
