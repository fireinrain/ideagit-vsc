export interface ParsedStashEntry {
  /** e.g. stash@{0} */
  selector: string;
  /** Reflog subject, e.g. "WIP on main: 1234abc initial" or a user message. */
  message: string;
  /** Committer date, ISO-ish as printed by Git (informational). */
  date?: string;
}

export const STASH_LIST_FORMAT = '%gd%x00%gs%x00%ci%x1e';

const RECORD_SEPARATOR = '\x1e';
const FIELD_SEPARATOR = '\x00';
const SELECTOR_PATTERN = /^stash@\{\d+\}$/;

/**
 * Parses `git stash list --format=<NUL fields, RS records>`.
 * Reflog messages may contain newlines, so lines are never record boundaries.
 */
export function parseStashList(input: string | Buffer): ParsedStashEntry[] {
  const text = typeof input === 'string' ? input : input.toString('utf8');
  const entries: ParsedStashEntry[] = [];
  for (const record of text.split(RECORD_SEPARATOR)) {
    const trimmed = record.replace(/^\n+/, '').replace(/\n+$/, '');
    if (!trimmed) continue;
    const fields = trimmed.split(FIELD_SEPARATOR);
    if (fields.length < 3) throw new Error(`Malformed stash record (${fields.length} fields)`);
    const [selector, message, date] = fields as [string, string, string];
    if (!SELECTOR_PATTERN.test(selector)) throw new Error(`Malformed stash selector: ${selector}`);
    const entry: ParsedStashEntry = { selector, message };
    if (date) entry.date = date;
    entries.push(entry);
  }
  return entries;
}

export function stashIndex(selector: string): number {
  const match = /^stash@\{(\d+)\}$/.exec(selector);
  return match ? Number(match[1]) : -1;
}

export function isValidStashSelector(selector: unknown): selector is string {
  return typeof selector === 'string' && SELECTOR_PATTERN.test(selector);
}
