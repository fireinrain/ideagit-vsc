import type { ChangeKind, FileChange } from '../../domain/status/fileChange';

export interface PorcelainBranchInfo {
  oid?: string;
  head?: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
}

export interface PorcelainStatus {
  branch: PorcelainBranchInfo;
  changes: FileChange[];
}

/**
 * Parser for `git status --porcelain=v2 -z --branch`.
 *
 * Records are NUL terminated. Record type `2` (rename/copy) is followed by one
 * extra NUL-terminated original path field, so the parser walks tokens instead
 * of splitting text into lines. Paths are never split on whitespace.
 */
export function parsePorcelainV2(input: Buffer | string): PorcelainStatus {
  const buffer = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  const fields = splitNul(buffer);
  const branch: PorcelainBranchInfo = {};
  const changes: FileChange[] = [];

  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (!field) continue;
    const type = field.charAt(0);
    switch (type) {
      case '#': {
        const content = field.slice(2);
        const space = content.indexOf(' ');
        const key = space === -1 ? content : content.slice(0, space);
        const value = space === -1 ? '' : content.slice(space + 1);
        if (key === 'branch.oid') branch.oid = value;
        else if (key === 'branch.head') branch.head = value;
        else if (key === 'branch.upstream') branch.upstream = value;
        else if (key === 'branch.ab') {
          const match = /^\+(\d+)\s+-(\d+)$/.exec(value);
          if (match) {
            branch.ahead = Number(match[1]);
            branch.behind = Number(match[2]);
          }
        }
        break;
      }
      case '1': {
        const tokens = field.split(' ');
        const xy = tokens[1] ?? '..';
        const filePath = tokens.slice(8).join(' ');
        if (filePath) changes.push(makeChange(filePath, xy));
        break;
      }
      case '2': {
        const tokens = field.split(' ');
        const xy = tokens[1] ?? '..';
        const filePath = tokens.slice(9).join(' ');
        const originalPath = fields[i + 1];
        i++;
        if (filePath) changes.push(makeChange(filePath, xy, originalPath));
        break;
      }
      case 'u': {
        const tokens = field.split(' ');
        const xy = tokens[1] ?? '..';
        const filePath = tokens.slice(10).join(' ');
        if (filePath) {
          const change = makeChange(filePath, xy);
          change.conflicted = true;
          changes.push(change);
        }
        break;
      }
      case '?': {
        const filePath = field.slice(2);
        if (filePath) {
          changes.push({
            path: filePath,
            indexStatus: null,
            worktreeStatus: 'untracked',
            untracked: true,
            ignored: false,
            conflicted: false,
          });
        }
        break;
      }
      case '!': {
        const filePath = field.slice(2);
        if (filePath) {
          changes.push({
            path: filePath,
            indexStatus: null,
            worktreeStatus: 'ignored',
            untracked: false,
            ignored: true,
            conflicted: false,
          });
        }
        break;
      }
      default:
        // Unknown record types are ignored rather than mis-parsed.
        break;
    }
  }

  return { branch, changes };
}

function makeChange(filePath: string, xy: string, originalPath?: string): FileChange {
  const x = xy.charAt(0);
  const y = xy.charAt(1);
  const change: FileChange = {
    path: filePath,
    indexStatus: mapCode(x),
    worktreeStatus: mapCode(y),
    untracked: false,
    ignored: false,
    conflicted: x === 'U' || y === 'U' || (x === 'D' && y === 'D'),
  };
  if (originalPath !== undefined) change.originalPath = originalPath;
  return change;
}

function mapCode(code: string): ChangeKind | null {
  switch (code) {
    case '.':
    case ' ':
    case '':
      return null;
    case 'M':
      return 'modified';
    case 'T':
      return 'type-changed';
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    case 'U':
      return 'conflicted';
    default:
      return null;
  }
}

/**
 * Splits a NUL-terminated buffer. Empty trailing fields are dropped. Paths are
 * decoded as UTF-8 for display; repositories with non-UTF-8 path bytes are a
 * documented limitation of the string-based VS Code API surface.
 */
function splitNul(buffer: Buffer): string[] {
  const fields: string[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0) {
      fields.push(buffer.subarray(start, i).toString('utf8'));
      start = i + 1;
    }
  }
  if (start < buffer.length) fields.push(buffer.subarray(start).toString('utf8'));
  return fields;
}
