/**
 * Versioned webview message protocol.
 *
 * Every message carries a protocol version, a request id and (when it targets
 * a repository) a repository id that the host resolves through its registry.
 * The host never trusts a path or a raw git argument coming from the webview.
 */
import type { LogFilter } from '../domain/commit/logFilter';
import type { DagRow } from '../domain/commit/dagLayout';
import type { ChangeGroupId } from '../domain/status/changeGroups';

export const PROTOCOL_VERSION = 1 as const;

/** UI strings for the Commit webview, translated by the extension host. */
export interface CommitStrings {
  allChangelists: string;
  groupConflicts: string;
  groupStaged: string;
  groupUnstaged: string;
  groupUntracked: string;
  nothingStaged: string;
  stagedCount: string;
  noChanges: string;
  binaryDiffUnavailable: string;
  noTextualChanges: string;
  diffTruncated: string;
  commit: string;
  amend: string;
  stage: string;
  unstage: string;
  discard: string;
  delete: string;
  merge: string;
  take: string;
  resolve: string;
  stageHunk: string;
  unstageHunk: string;
  stageLines: string;
  unstageLines: string;
  working: string;
  commitCreated: string;
  commitFailed: string;
  invalidAuthor: string;
  selectChange: string;
  selectLine: string;
  selectLineTitle: string;
  stageFileTitle: string;
  unstageFileTitle: string;
  discardFileTitle: string;
  deleteUntrackedTitle: string;
  discardWorktreeTitle: string;
  mergeEditorTitle: string;
  takeSideTitle: string;
  resolveFileTitle: string;
  historyTitle: string;
}

export interface MessagePartDto {
  text: string;
  url?: string;
}

export interface RepoListItem {
  repoId: string;
  label: string;
  rootPath: string;
  headLabel: string;
}

export interface BranchItem {
  name: string;
  kind: 'head' | 'branch' | 'remote' | 'tag' | 'other';
  current: boolean;
}

/** UI strings for the Log webview, translated by the extension host. */
export interface LogStrings {
  allBranches: string;
  groupLocal: string;
  groupRemote: string;
  groupTags: string;
  noCommits: string;
  menuCopyHash: string;
  menuCheckout: string;
  menuNewBranch: string;
  menuCreateTag: string;
  menuInteractiveRebase: string;
  menuResetHere: string;
  menuCompareWithLocal: string;
  menuOpenOnRemote: string;
  parentDiffAgainst: string;
  parent: string;
  binaryDiffUnavailable: string;
  noTextualChanges: string;
  diffTruncated: string;
  menuOpenFile: string;
  menuOpenAtRevision: string;
  menuFileHistory: string;
  menuCopyPath: string;
  menuOpenRemote: string;
}

export interface CommitListEntry {
  hash: string;
  shortHash: string;
  subject: string;
  authorName: string;
  authorDate: number;
  refs: { name: string; kind: string }[];
  parents: string[];
  dag: DagRow;
}

export interface FileListEntry {
  path: string;
  originalPath?: string;
  status: string;
}

export interface Envelope<TType extends string, TPayload> {
  v: typeof PROTOCOL_VERSION;
  requestId: string;
  type: TType;
  repoId?: string;
  payload: TPayload;
}

export type CommitAction =
  | 'copyHash'
  | 'checkout'
  | 'createBranch'
  | 'interactiveRebase'
  | 'createTag'
  | 'resetHere'
  | 'compareWithLocal'
  | 'openRemoteCommit';

// ---------------------------------------------------------------------------
// Webview -> Host
// ---------------------------------------------------------------------------

export type WebviewToHost =
  | Envelope<'ready', Record<string, never>>
  | Envelope<'repo.select', { repoId: string }>
  | Envelope<'log.query', { filter: LogFilter }>
  | Envelope<'log.loadMore', Record<string, never>>
  | Envelope<'commit.select', { hash: string; parentHash?: string }>
  | Envelope<'commit.action', { hash: string; action: CommitAction }>
  | Envelope<'file.select', { hash: string; parentHash: string; path: string }>
  | Envelope<'file.action', { hash: string; path: string; action: 'open' | 'openAtRevision' | 'history' | 'copyPath' | 'openRemote' }>
  | Envelope<'diff.open', { hash: string; parentHash: string; path: string }>
  | Envelope<'layout.save', { panes: Record<string, number> }>
  | Envelope<'open.external', { url: string }>
  | Envelope<'refresh', Record<string, never>>;

// ---------------------------------------------------------------------------
// Host -> Webview
// ---------------------------------------------------------------------------

export type HostToWebview =
  | Envelope<'init', { repos: RepoListItem[]; selectedRepoId?: string; branches: BranchItem[]; layout?: Record<string, number>; strings: LogStrings }>
  | Envelope<'log.page', {
      commits: CommitListEntry[];
      offset: number;
      hasMore: boolean;
      generation: number;
      filter: LogFilter;
      reset: boolean;
    }>
  | Envelope<'commit.details', {
      hash: string;
      message: string;
      /** Message split into text and issue-link parts (optional). */
      messageParts?: MessagePartDto[];
      authorName: string;
      authorEmail?: string;
      authorDate: number;
      commitDate?: number;
      parents: string[];
      /** Parent used for the file list / diff preview. */
      parentHash: string;
      refs: { name: string; kind: string }[];
      files: FileListEntry[];
    }>
  | Envelope<'diff.preview', { hash: string; parentHash: string; path: string; patch: string; binary: boolean; truncated: boolean }>
  | Envelope<'repo.snapshot', { headLabel: string; operationLabel: string; changes: { index: number; workingTree: number; untracked: number; merge: number } }>
  | Envelope<'busy', { busy: boolean; label?: string }>
  | Envelope<'error', { message: string; detail?: string }>;

const MAX_TEXT = 2_000;

/** Runtime validation for anything the webview sends. Unknown shapes are rejected. */
export function parseWebviewMessage(raw: unknown): WebviewToHost | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw['v'] !== PROTOCOL_VERSION) return undefined;
  if (typeof raw['requestId'] !== 'string' || raw['requestId'].length === 0 || raw['requestId'].length > 100) {
    return undefined;
  }
  const type = raw['type'];
  if (typeof type !== 'string') return undefined;
  const payload = isRecord(raw['payload']) ? raw['payload'] : {};
  const repoId = typeof raw['repoId'] === 'string' ? raw['repoId'] : undefined;

  const base = { v: PROTOCOL_VERSION, requestId: raw['requestId'], repoId };

  switch (type) {
    case 'ready':
      return { ...base, type, payload: {} };
    case 'repo.select': {
      const selected = payload['repoId'];
      if (typeof selected !== 'string' || selected.length === 0) return undefined;
      return { ...base, type, payload: { repoId: selected.slice(0, MAX_TEXT) } };
    }
    case 'log.query': {
      const filter = sanitizeFilter(payload['filter']);
      return { ...base, type, payload: { filter } };
    }
    case 'log.loadMore':
      return { ...base, type, payload: {} };
    case 'refresh':
      return { ...base, type, payload: {} };
    case 'layout.save': {
      const panes = sanitizeLayout(payload['panes']);
      if (!panes) return undefined;
      return { ...base, type, payload: { panes } };
    }
    case 'open.external': {
      const url = readString(payload['url'], 2000);
      if (!url || !/^https?:\/\//i.test(url)) return undefined;
      return { ...base, type, payload: { url } };
    }
    case 'commit.select': {
      const hash = readHash(payload['hash']);
      if (!hash) return undefined;
      const parentHash = readHash(payload['parentHash']);
      return { ...base, type, payload: parentHash ? { hash, parentHash } : { hash } };
    }
    case 'commit.action': {
      const hash = readHash(payload['hash']);
      const action = payload['action'];
      if (!hash) return undefined;
      const allowed: CommitAction[] = [
        'copyHash',
        'checkout',
        'createBranch',
        'interactiveRebase',
        'createTag',
        'resetHere',
        'compareWithLocal',
        'openRemoteCommit',
      ];
      if (!allowed.includes(action as CommitAction)) return undefined;
      return { ...base, type, payload: { hash, action: action as CommitAction } };
    }
    case 'file.select':
    case 'diff.open': {
      const hash = readHash(payload['hash']);
      const parentHash = readHash(payload['parentHash']);
      const path = readPath(payload['path']);
      if (!hash || !parentHash || !path) return undefined;
      return { ...base, type, payload: { hash, parentHash, path } };
    }
    case 'file.action': {
      const hash = readHash(payload['hash']);
      const path = readPath(payload['path']);
      const action = payload['action'];
      if (!hash || !path) return undefined;
      if (
        action !== 'open' &&
        action !== 'openAtRevision' &&
        action !== 'history' &&
        action !== 'copyPath' &&
        action !== 'openRemote'
      ) {
        return undefined;
      }
      return { ...base, type, payload: { hash, path, action } };
    }
    default:
      return undefined;
  }
}

function sanitizeFilter(input: unknown): LogFilter {  if (!isRecord(input)) return {};
  const out: LogFilter = {};
  const text = readString(input['text'], 200);
  if (text) out.text = text;
  const branch = readString(input['branch'], 200);
  if (branch) out.branch = branch;
  const author = readString(input['author'], 100);
  if (author) out.author = author;
  const path = readString(input['path'], 500);
  if (path) out.path = path;
  if (input['hideMerges'] === true) out.hideMerges = true;
  return out;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readString(value: unknown, maxLength = MAX_TEXT): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) return undefined;
  if (trimmed.includes('\0')) return undefined;
  return trimmed;
}

/**
 * Git object ids are hex. Rejecting anything else keeps the value safe to pass
 * as a positional argument to git (and it is still passed as an argv element,
 * never through a shell).
 */
export function readHash(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return /^[0-9a-f]{4,64}$/i.test(value) ? value : undefined;
}

export function readPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.length === 0 || value.length > 4096) return undefined;
  if (value.includes('\0')) return undefined;
  return value;
}

/** Accepts Git's "Name <email>" author format only. */
export function readAuthor(value: unknown): string | undefined {
  const text = readString(value, 200);
  if (!text || text.includes('\n')) return undefined;
  return /^[^<>]+<[^<>\s]+@[^<>\s]+>$/.test(text) ? text : undefined;
}

/** Validates a persisted webview layout: bounded keys and finite sizes. */
export function sanitizeLayout(input: unknown): Record<string, number> | undefined {
  if (!isRecord(input)) return undefined;
  const entries = Object.entries(input);
  if (entries.length > 20) return undefined;
  const result: Record<string, number> = {};
  for (const [key, value] of entries) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(key)) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100_000) return undefined;
    result[key] = Math.round(value);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Commit view (separate webview in the IdeaGit view container)
// ---------------------------------------------------------------------------

export interface CommitFileItem {
  path: string;
  originalPath?: string;
  status: string;
  /** Changelist metadata assignment (default list included). */
  changelistId?: string;
}

export type CommitWebviewToHost =
  | Envelope<'ready', Record<string, never>>
  | Envelope<'repo.select', { repoId: string }>
  | Envelope<'file.select', { path: string; group: ChangeGroupId }>
  | Envelope<'diff.open', { path: string; group: ChangeGroupId }>
  | Envelope<'file.stage', { path: string; group: ChangeGroupId }>
  | Envelope<'file.unstage', { path: string; group: ChangeGroupId }>
  | Envelope<'file.discard', { path: string; group: ChangeGroupId }>
  | Envelope<'file.merge', { path: string; group: ChangeGroupId }>
  | Envelope<'file.resolve', { path: string; group: ChangeGroupId }>
  | Envelope<'file.takeSide', { path: string; group: ChangeGroupId; side: 'ours' | 'theirs' | 'ask' }>
  | Envelope<'hunk.apply', { path: string; group: ChangeGroupId; hunkIndex: number }>
  | Envelope<'hunk.applyLines', { path: string; group: ChangeGroupId; hunkIndex: number; lines: number[] }>
  | Envelope<'commit.execute', { message: string; amend?: boolean; signoff?: boolean; sign?: boolean; author?: string; push?: boolean; changelistId?: string }>
  | Envelope<'amend.prepare', Record<string, never>>
  | Envelope<'commit.history', Record<string, never>>
  | Envelope<'commit.template', Record<string, never>>
  | Envelope<'layout.save', { panes: Record<string, number> }>
  | Envelope<'refresh', Record<string, never>>;

export type CommitHostToWebview =
  | Envelope<'init', { repos: RepoListItem[]; selectedRepoId?: string; layout?: Record<string, number>; changelists?: { id: string; name: string; isDefault: boolean }[]; strings: CommitStrings }>
  | Envelope<'changes', {
      headLabel: string;
      operationLabel: string;
      staged: CommitFileItem[];
      unstaged: CommitFileItem[];
      untracked: CommitFileItem[];
      conflicted: CommitFileItem[];
    }>
  | Envelope<'diff.preview', {
      path: string;
      group: ChangeGroupId;
      patch: string;
      binary: boolean;
      truncated: boolean;
    }>
  | Envelope<'commit.result', { success: boolean; error?: string }>
  | Envelope<'amend.message', { message: string }>
  | Envelope<'commit.message', { message: string; source: 'history' | 'template' }>
  | Envelope<'busy', { busy: boolean; label?: string }>
  | Envelope<'error', { message: string; detail?: string }>;

export function isChangeGroupId(value: unknown): value is ChangeGroupId {
  return value === 'staged' || value === 'unstaged' || value === 'untracked' || value === 'conflicted';
}

export function parseCommitWebviewMessage(raw: unknown): CommitWebviewToHost | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw['v'] !== PROTOCOL_VERSION) return undefined;
  const requestId = raw['requestId'];
  if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 100) return undefined;
  const type = raw['type'];
  if (typeof type !== 'string') return undefined;
  const payload = isRecord(raw['payload']) ? raw['payload'] : {};
  const repoId = typeof raw['repoId'] === 'string' ? raw['repoId'] : undefined;
  const base = { v: PROTOCOL_VERSION, requestId, repoId };

  switch (type) {
    case 'ready':
      return { ...base, type, payload: {} };
    case 'refresh':
      return { ...base, type, payload: {} };
    case 'repo.select': {
      const selected = payload['repoId'];
      if (typeof selected !== 'string' || selected.length === 0) return undefined;
      return { ...base, type, payload: { repoId: selected.slice(0, MAX_TEXT) } };
    }
    case 'file.select':
    case 'diff.open':
    case 'file.stage':
    case 'file.unstage':
    case 'file.discard':
    case 'file.merge':
    case 'file.resolve': {
      const path = readPath(payload['path']);
      const group = payload['group'];
      if (!path || !isChangeGroupId(group)) return undefined;
      return { ...base, type, payload: { path, group } };
    }
    case 'file.takeSide': {
      const path = readPath(payload['path']);
      const group = payload['group'];
      const side = payload['side'];
      if (!path || !isChangeGroupId(group)) return undefined;
      if (side !== 'ours' && side !== 'theirs' && side !== 'ask') return undefined;
      return { ...base, type, payload: { path, group, side } };
    }
    case 'layout.save': {
      const panes = sanitizeLayout(payload['panes']);
      if (!panes) return undefined;
      return { ...base, type, payload: { panes } };
    }
    case 'commit.execute': {
      const message = readString(payload['message'], 5000);
      if (!message) return undefined;
      const amend = payload['amend'] === true;
      const signoff = payload['signoff'] === true;
      const sign = payload['sign'] === true;
      const author = readAuthor(payload['author']);
      const push = payload['push'] === true;
      const changelistId = readString(payload['changelistId'], 100);
      return {
        ...base,
        type,
        payload: {
          message,
          ...(amend ? { amend: true } : {}),
          ...(signoff ? { signoff: true } : {}),
          ...(sign ? { sign: true } : {}),
          ...(author ? { author } : {}),
          ...(push ? { push: true } : {}),
          ...(changelistId ? { changelistId } : {}),
        },
      };
    }
    case 'hunk.apply': {
      const path = readPath(payload['path']);
      const group = payload['group'];
      const hunkIndex = payload['hunkIndex'];
      if (!path || !isChangeGroupId(group)) return undefined;
      if (typeof hunkIndex !== 'number' || !Number.isInteger(hunkIndex) || hunkIndex < 0 || hunkIndex > 100_000) {
        return undefined;
      }
      return { ...base, type, payload: { path, group, hunkIndex } };
    }
    case 'hunk.applyLines': {
      const path = readPath(payload['path']);
      const group = payload['group'];
      const hunkIndex = payload['hunkIndex'];
      const lines = payload['lines'];
      if (!path || !isChangeGroupId(group)) return undefined;
      if (typeof hunkIndex !== 'number' || !Number.isInteger(hunkIndex) || hunkIndex < 0 || hunkIndex > 100_000) {
        return undefined;
      }
      if (!Array.isArray(lines) || lines.length === 0 || lines.length > 10_000) return undefined;
      if (!lines.every((line) => typeof line === 'number' && Number.isInteger(line) && line >= 0 && line <= 100_000)) {
        return undefined;
      }
      const unique = [...new Set(lines as number[])].sort((a, b) => a - b);
      return { ...base, type, payload: { path, group, hunkIndex, lines: unique } };
    }
    case 'amend.prepare':
      return { ...base, type, payload: {} };
    case 'commit.history':
      return { ...base, type, payload: {} };
    case 'commit.template':
      return { ...base, type, payload: {} };
    default:
      return undefined;
  }
}
