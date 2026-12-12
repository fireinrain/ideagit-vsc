export interface ParsedLogEntry {
  hash: string;
  parents: string[];
  authorName: string;
  authorEmail?: string;
  /** Unix milliseconds. */
  authorDate: number;
  /** Unix milliseconds. */
  commitDate: number;
  /**
   * Commit message field. `git log` with LOG_FORMAT yields the subject,
   * `git show` with SHOW_FORMAT yields the full message body.
   */
  message: string;
  /** Raw decoration strings, e.g. "HEAD -> main", "origin/main", "tag: v1.0". */
  decorations: string[];
}

const RECORD_SEPARATOR = '\x1e';
const FIELD_SEPARATOR = '\x00';

/**
 * Machine format: NUL separated fields, ASCII record separator between
 * commits. No field is parsed by splitting lines.
 */
export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%ct', '%s', '%D'].join('%x00') + '%x1e';
export const SHOW_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%ct', '%B', '%D'].join('%x00') + '%x1e';

export function parseLog(input: string | Buffer): ParsedLogEntry[] {
  const text = typeof input === 'string' ? input : input.toString('utf8');
  const entries: ParsedLogEntry[] = [];
  for (const record of text.split(RECORD_SEPARATOR)) {
    const entry = parseLogRecord(record);
    if (entry) entries.push(entry);
  }
  return entries;
}

/** Parses a single record (no record-separator splitting, so %B may contain RS). */
export function parseLogRecord(record: string): ParsedLogEntry | undefined {
  const trimmed = record.replace(/^\n+/, '').replace(/\n+$/, '');
  if (!trimmed) return undefined;
  const fields = trimmed.split(FIELD_SEPARATOR);
  if (fields.length < 8) {
    throw new Error(`Malformed git log record (${fields.length} fields)`);
  }
  const [hash, parents, authorName, authorEmail, authorAt, commitAt, message, decorations] = fields as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (!hash) throw new Error('Malformed git log record: empty hash');
  const entry: ParsedLogEntry = {
    hash,
    parents: parents ? parents.split(' ').filter((p) => p.length > 0) : [],
    authorName,
    authorDate: Number(authorAt) * 1000,
    commitDate: Number(commitAt) * 1000,
    message,
    decorations: decorations
      .split(',')
      .map((decoration) => decoration.trim())
      .filter((decoration) => decoration.length > 0),
  };
  if (authorEmail) entry.authorEmail = authorEmail;
  return entry;
}
