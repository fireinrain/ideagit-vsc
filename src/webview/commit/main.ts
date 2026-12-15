import './styles.css';
import { PROTOCOL_VERSION } from '../../protocol/messages';
import type { CommitFileItem, CommitHostToWebview, CommitStrings } from '../../protocol/messages';
import type { ChangeGroupId } from '../../domain/status/changeGroups';
import { icon, initIcons } from '../shared/icons';
import { measureHeight } from '../shared/layout';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();

// Provided by the host on init; rendering only happens after that.
let strings: CommitStrings;

interface State {
  selectedRepoId?: string;
  selectedChangelistId?: string;
  items: Record<ChangeGroupId, CommitFileItem[]>;
  selected?: { path: string; group: ChangeGroupId };
  collapsed: Set<ChangeGroupId>;
}

const state: State = {
  items: { staged: [], unstaged: [], untracked: [], conflicted: [] },
  collapsed: new Set<ChangeGroupId>(),
};

const repoSelect = required<HTMLSelectElement>('repo-select');
const changelistSelect = required<HTMLSelectElement>('changelist-select');
const headLabel = required('head-label');
const operationLabel = required('operation-label');
const refreshButton = required<HTMLButtonElement>('refresh');
const changesContainer = required('changes');
const diffTitle = required('diff-title');
const diffPreview = required<HTMLDivElement>('diff-preview');
const openDiffButton = required<HTMLButtonElement>('open-diff');
const commitMessage = required<HTMLTextAreaElement>('commit-message');
const commitHistoryButton = required<HTMLButtonElement>('commit-history');
const commitButton = required<HTMLButtonElement>('commit-button');
const commitButtonLabel = required('commit-button-label');
const amendCheckbox = required<HTMLInputElement>('amend-checkbox');
const signoffCheckbox = required<HTMLInputElement>('signoff-checkbox');
const signCheckbox = required<HTMLInputElement>('sign-checkbox');
const authorOverride = required<HTMLInputElement>('author-override');
const commitPushButton = required<HTMLButtonElement>('commit-push-button');
const stagedCountLabel = required('staged-count');
const statusLine = required('status');

let stagedCount = 0;
let committing = false;
let templateRequested = false;

initIcons();

const app = required('app');
const horizontalSplitter = required('splitter-horizontal');

const MIN_CHANGES_HEIGHT = 100;
const MAX_CHANGES_HEIGHT = 900;
let changesHeight = 260;
let persistTimer: ReturnType<typeof setTimeout> | undefined;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function applyLayout(): void {
  app.style.setProperty('--changes-height', `${Math.round(changesHeight)}px`);
}

function initLayout(layout?: Record<string, number>): void {
  const saved = layout?.['changesHeight'];
  if (typeof saved === 'number') changesHeight = clamp(saved, MIN_CHANGES_HEIGHT, MAX_CHANGES_HEIGHT);
  applyLayout();
}

function persistLayout(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    vscode.postMessage({
      v: PROTOCOL_VERSION,
      requestId: nextId(),
      type: 'layout.save',
      repoId: state.selectedRepoId,
      payload: { panes: { changesHeight: Math.round(changesHeight) } },
    });
  }, 300);
}

horizontalSplitter.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  const startY = event.clientY;
  const initial = changesHeight;
  horizontalSplitter.setPointerCapture(event.pointerId);
  const onMove = (moveEvent: PointerEvent): void => {
    changesHeight = clamp(initial + (moveEvent.clientY - startY), MIN_CHANGES_HEIGHT, MAX_CHANGES_HEIGHT);
    applyLayout();
  };
  const onUp = (): void => {
    horizontalSplitter.removeEventListener('pointermove', onMove);
    horizontalSplitter.removeEventListener('pointerup', onUp);
    horizontalSplitter.removeEventListener('pointercancel', onUp);
    persistLayout();
  };
  horizontalSplitter.addEventListener('pointermove', onMove);
  horizontalSplitter.addEventListener('pointerup', onUp);
  horizontalSplitter.addEventListener('pointercancel', onUp);
});

horizontalSplitter.addEventListener('keydown', (event) => {
  const step = event.shiftKey ? 64 : 16;
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  // The changes list is above the splitter: ArrowDown grows it.
  changesHeight = clamp(
    changesHeight + (event.key === 'ArrowDown' ? step : -step),
    MIN_CHANGES_HEIGHT,
    MAX_CHANGES_HEIGHT,
  );
  applyLayout();
  persistLayout();
});

applyLayout();

window.addEventListener('message', (event: MessageEvent<CommitHostToWebview>) => {
  const message = event.data;
  switch (message.type) {
    case 'init':
      strings = message.payload.strings;
      renderInit(message.payload.repos, message.payload.selectedRepoId, message.payload.changelists);
      initLayout(message.payload.layout);
      if (!templateRequested && !commitMessage.value.trim()) {
        templateRequested = true;
        vscode.postMessage({
          v: PROTOCOL_VERSION,
          requestId: nextId(),
          type: 'commit.template',
          repoId: state.selectedRepoId,
          payload: {},
        });
      }
      break;
    case 'changes':
      renderChanges(message.payload);
      break;
    case 'diff.preview':
      renderDiff(message.payload);
      break;
    case 'commit.result':
      committing = false;
      if (message.payload.success) {
        commitMessage.value = '';
        amendCheckbox.checked = false;
        authorOverride.value = '';
        setStatus(strings.commitCreated);
      } else {
        // Keep the message and the index intact on failure.
        setStatus(message.payload.error ?? strings.commitFailed, 'error');
      }
      updateCommitButton();
      break;
    case 'amend.message':
      commitMessage.value = message.payload.message;
      updateCommitButton();
      commitMessage.focus();
      break;
    case 'commit.message':
      // A template only fills an empty message; history selection replaces it.
      if (message.payload.source === 'template' && commitMessage.value.trim().length > 0) break;
      commitMessage.value = message.payload.message;
      updateCommitButton();
      break;
    case 'busy':
      setBusy(message.payload.busy, message.payload.label);
      break;
    case 'error':
      setStatus(message.payload.message, 'error');
      break;
  }
});

repoSelect.addEventListener('change', () => {
  state.selectedRepoId = repoSelect.value;
  state.selected = undefined;
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'repo.select',
    payload: { repoId: repoSelect.value },
  });
});

changelistSelect.addEventListener('change', () => {
  state.selectedChangelistId = changelistSelect.value || undefined;
  renderGroups();
  updateCommitButton();
});

refreshButton.addEventListener('click', () => {
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'refresh',
    repoId: state.selectedRepoId,
    payload: {},
  });
});

openDiffButton.addEventListener('click', () => {
  if (!state.selected) return;
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'diff.open',
    repoId: state.selectedRepoId,
    payload: { path: state.selected.path, group: state.selected.group },
  });
});

commitMessage.addEventListener('input', updateCommitButton);
commitHistoryButton.addEventListener('click', () => {
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'commit.history',
    repoId: state.selectedRepoId,
    payload: {},
  });
});
amendCheckbox.addEventListener('change', () => {
  updateCommitButton();
  if (!amendCheckbox.checked) return;
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'amend.prepare',
    repoId: state.selectedRepoId,
    payload: {},
  });
});
commitMessage.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    postCommit(false);
  }
});
commitButton.addEventListener('click', () => postCommit(false));
commitPushButton.addEventListener('click', () => postCommit(true));

function updateCommitButton(): void {
  const hasContent = stagedCount > 0 || amendCheckbox.checked;
  const canCommit = hasContent && commitMessage.value.trim().length > 0 && !committing;
  commitButton.disabled = !canCommit;
  commitPushButton.disabled = !canCommit;
  commitButtonLabel.textContent = amendCheckbox.checked ? strings.amend : strings.commit;
  stagedCountLabel.textContent = stagedCount > 0 ? format(strings.stagedCount, stagedCount) : strings.nothingStaged;
}

function postCommit(push: boolean): void {
  if (commitButton.disabled) return;
  const author = authorOverride.value.trim();
  if (author && !/^[^<>]+<[^<>\s]+@[^<>\s]+>$/.test(author)) {
    setStatus(strings.invalidAuthor, 'error');
    return;
  }
  committing = true;
  updateCommitButton();
  const payload: {
    message: string;
    amend?: boolean;
    signoff?: boolean;
    sign?: boolean;
    author?: string;
    push?: boolean;
    changelistId?: string;
  } = { message: commitMessage.value };
  if (amendCheckbox.checked) payload.amend = true;
  if (signoffCheckbox.checked) payload.signoff = true;
  if (signCheckbox.checked) payload.sign = true;
  if (author) payload.author = author;
  if (push) payload.push = true;
  if (state.selectedChangelistId) payload.changelistId = state.selectedChangelistId;
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'commit.execute',
    repoId: state.selectedRepoId,
    payload,
  });
}

function groups(): { id: ChangeGroupId; title: string; icon: string }[] {
  return [
    { id: 'conflicted', title: strings.groupConflicts, icon: 'merge' },
    { id: 'staged', title: strings.groupStaged, icon: 'commit' },
    { id: 'unstaged', title: strings.groupUnstaged, icon: 'changes' },
    { id: 'untracked', title: strings.groupUntracked, icon: 'changes' },
  ];
}

function groupTitle(id: ChangeGroupId): string {
  return groups().find((group) => group.id === id)?.title ?? id;
}

function renderInit(
  repos: { repoId: string; label: string }[],
  selectedRepoId: string | undefined,
  changelists: { id: string; name: string; isDefault: boolean }[] | undefined,
): void {
  if (selectedRepoId) state.selectedRepoId = selectedRepoId;
  repoSelect.replaceChildren();
  for (const repo of repos) {
    const option = document.createElement('option');
    option.value = repo.repoId;
    option.textContent = repo.label;
    if (repo.repoId === state.selectedRepoId) option.selected = true;
    repoSelect.append(option);
  }

  const previous = changelistSelect.value;
  changelistSelect.replaceChildren();
  const all = document.createElement('option');
  all.value = '';
  all.textContent = strings.allChangelists;
  changelistSelect.append(all);
  for (const list of changelists ?? []) {
    const option = document.createElement('option');
    option.value = list.id;
    option.textContent = list.name;
    changelistSelect.append(option);
  }
  const stillExists = [...changelistSelect.options].some((option) => option.value === previous);
  changelistSelect.value = stillExists ? previous : '';
  state.selectedChangelistId = changelistSelect.value || undefined;
}

function visibleItems(items: CommitFileItem[]): CommitFileItem[] {
  return state.selectedChangelistId
    ? items.filter((item) => item.changelistId === state.selectedChangelistId)
    : items;
}

function renderChanges(payload: Extract<CommitHostToWebview, { type: 'changes' }>['payload']): void {
  state.items = {
    staged: payload.staged,
    unstaged: payload.unstaged,
    untracked: payload.untracked,
    conflicted: payload.conflicted,
  };
  headLabel.textContent = payload.headLabel;
  operationLabel.textContent = payload.operationLabel;
  operationLabel.hidden = payload.operationLabel.length === 0;
  stagedCount = visibleItems(payload.staged).length;
  updateCommitButton();
  renderGroups();
}

type ChangeRow =
  | { type: 'group'; group: ChangeGroupId; title: string; icon: string; count: number; collapsed: boolean }
  | { type: 'file'; group: ChangeGroupId; item: CommitFileItem };

const ROW_HEIGHT_DEFAULT = 26;
// Measured from CSS after the DOM exists so it follows the editor font size.
let ROW_HEIGHT = ROW_HEIGHT_DEFAULT;
const ROW_BUFFER = 6;
let rows: ChangeRow[] = [];
let renderedStart = -1;
let renderedEnd = -1;
let virtualFrame: number | undefined;

const changesSpacer = document.createElement('div');
changesSpacer.className = 'changes-spacer';
const changesRows = document.createElement('div');
changesRows.className = 'changes-rows';
changesContainer.replaceChildren(changesSpacer, changesRows);
ROW_HEIGHT = measureHeight('file-row', changesContainer, ROW_HEIGHT_DEFAULT);

function buildRows(): ChangeRow[] {
  const result: ChangeRow[] = [];
  for (const group of groups()) {
    const items = visibleItems(state.items[group.id]);
    if (items.length === 0) continue;
    const collapsed = state.collapsed.has(group.id);
    result.push({
      type: 'group',
      group: group.id,
      title: group.title,
      icon: group.icon,
      count: items.length,
      collapsed,
    });
    if (!collapsed) {
      for (const item of items) result.push({ type: 'file', group: group.id, item });
    }
  }
  return result;
}

function renderGroups(): void {
  rows = buildRows();
  updateVirtualRows(true);
}

function updateVirtualRows(force = false): void {
  changesSpacer.style.height = `${rows.length * ROW_HEIGHT}px`;
  const scrollTop = changesContainer.scrollTop;
  const viewport = changesContainer.clientHeight || 1;
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - ROW_BUFFER);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + ROW_BUFFER);
  if (!force && start === renderedStart && end === renderedEnd) return;
  renderedStart = start;
  renderedEnd = end;
  changesRows.style.transform = `translateY(${start * ROW_HEIGHT}px)`;
  changesRows.replaceChildren();

  if (rows.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No changes in the working tree.';
    changesRows.append(empty);
    return;
  }
  for (let index = start; index < end; index++) {
    const row = rows[index];
    if (!row) continue;
    changesRows.append(row.type === 'group' ? createGroupHeader(row) : createFileRow(row.item, row.group));
  }
}

function createGroupHeader(row: Extract<ChangeRow, { type: 'group' }>): HTMLElement {
  const header = document.createElement('button');
  header.type = 'button';
  header.className = 'group-header';
  header.setAttribute('aria-expanded', String(!row.collapsed));
  header.append(icon(row.icon));
  const title = document.createElement('span');
  title.className = 'group-title';
  title.textContent = row.title;
  const count = document.createElement('span');
  count.className = 'group-count';
  count.textContent = String(row.count);
  header.append(title, count);
  header.addEventListener('click', () => {
    if (row.collapsed) state.collapsed.delete(row.group);
    else state.collapsed.add(row.group);
    renderGroups();
  });
  return header;
}

changesContainer.addEventListener('scroll', () => {
  if (virtualFrame !== undefined) return;
  virtualFrame = requestAnimationFrame(() => {
    virtualFrame = undefined;
    updateVirtualRows();
  });
});

window.addEventListener('resize', () => {
  ROW_HEIGHT = measureHeight('file-row', changesContainer, ROW_HEIGHT);
  updateVirtualRows(true);
});

function createFileRow(item: CommitFileItem, group: ChangeGroupId): HTMLElement {
  const row = document.createElement('div');
  row.className = 'file-row';
  if (state.selected?.path === item.path && state.selected?.group === group) row.classList.add('selected');
  row.title = item.originalPath ? `${item.originalPath} → ${item.path}` : item.path;

  const badge = document.createElement('span');
  badge.className = item.status === '?' ? 'file-status status-untracked' : `file-status status-${item.status}`;
  badge.textContent = item.status;

  const name = document.createElement('span');
  name.className = 'file-path';
  name.textContent = item.originalPath ? `${item.originalPath} → ${item.path}` : item.path;

  row.append(badge, name);

  const actions = document.createElement('span');
  actions.className = 'file-actions';
  if (group === 'conflicted') {
    actions.append(
      makeAction(strings.merge, strings.mergeEditorTitle, () => postChangeAction('file.merge', item.path, group)),
      makeAction(strings.take, strings.takeSideTitle, () => postTakeSide(item.path, group)),
      makeAction(strings.resolve, strings.resolveFileTitle, () => postChangeAction('file.resolve', item.path, group)),
    );
  } else if (group === 'staged') {
    actions.append(
      makeAction(strings.unstage, strings.unstageFileTitle, () => postChangeAction('file.unstage', item.path, group)),
      makeAction(strings.discard, strings.discardFileTitle, () => postChangeAction('file.discard', item.path, group)),
    );
  } else {
    actions.append(
      makeAction(strings.stage, strings.stageFileTitle, () => postChangeAction('file.stage', item.path, group)),
      makeAction(
        group === 'untracked' ? strings.delete : strings.discard,
        group === 'untracked' ? strings.deleteUntrackedTitle : strings.discardWorktreeTitle,
        () => postChangeAction('file.discard', item.path, group),
      ),
    );
  }
  row.append(actions);

  row.addEventListener('click', () => {
    state.selected = { path: item.path, group };
    renderGroups();
    vscode.postMessage({
      v: PROTOCOL_VERSION,
      requestId: nextId(),
      type: 'file.select',
      repoId: state.selectedRepoId,
      payload: { path: item.path, group },
    });
  });
  row.tabIndex = 0;
  row.setAttribute('role', 'button');
  row.setAttribute('aria-label', format(strings.selectChange, groupTitle(group), item.path));
  row.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      row.click();
    }
  });
  return row;
}

function makeAction(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'file-action';
  button.textContent = label;
  button.title = title;
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  return button;
}

function postChangeAction(
  type: 'file.stage' | 'file.unstage' | 'file.discard' | 'file.merge' | 'file.resolve',
  path: string,
  group: ChangeGroupId,
): void {
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type,
    repoId: state.selectedRepoId,
    payload: { path, group },
  });
}

function postTakeSide(path: string, group: ChangeGroupId): void {
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'file.takeSide',
    repoId: state.selectedRepoId,
    payload: { path, group, side: 'ask' },
  });
}

function renderDiff(payload: Extract<CommitHostToWebview, { type: 'diff.preview' }>['payload']): void {
  state.selected = { path: payload.path, group: payload.group };
  renderGroups();
  diffTitle.textContent = payload.path;
  diffPreview.replaceChildren();
  openDiffButton.disabled = false;

  if (payload.binary) {
    appendPlain(strings.binaryDiffUnavailable);
    return;
  }
  if (!payload.patch) {
    appendPlain(strings.noTextualChanges);
    return;
  }

  const canApplyHunks = payload.group === 'staged' || payload.group === 'unstaged';
  const header = document.createElement('pre');
  header.className = 'diff-header-lines';
  diffPreview.append(header);

  let hunkIndex = -1;
  let currentHunk: HunkView | undefined;
  for (const line of payload.patch.split('\n')) {
    if (line.startsWith('@@')) {
      hunkIndex += 1;
      currentHunk = createHunkView(hunkIndex, line, payload.path, payload.group, canApplyHunks);
      diffPreview.append(currentHunk.block);
      continue;
    }
    if (!currentHunk) {
      header.textContent += `${line}\n`;
      continue;
    }
    currentHunk.append(line);
  }

  if (payload.truncated) appendPlain(strings.diffTruncated);
}

interface HunkView {
  block: HTMLElement;
  append(line: string): void;
}

/**
 * One hunk with its own line selection state. Each invocation keeps its own
 * closure, so selections in different hunks never interfere.
 */
function createHunkView(
  hunkIndex: number,
  headerLine: string,
  path: string,
  group: ChangeGroupId,
  canApply: boolean,
): HunkView {
  const selection = new Set<number>();
  let bodyIndex = -1;

  const block = document.createElement('div');
  block.className = 'hunk';

  const title = document.createElement('div');
  title.className = 'hunk-header';
  const label = document.createElement('span');
  label.className = 'hunk-title';
  label.textContent = headerLine;
  title.append(label);

  let button: HTMLButtonElement | undefined;
  const updateButton = (): void => {
    if (!button) return;
    button.textContent =
      selection.size > 0
        ? format(group === 'staged' ? strings.unstageLines : strings.stageLines, selection.size)
        : group === 'staged'
          ? strings.unstageHunk
          : strings.stageHunk;
  };

  if (canApply) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'hunk-action';
    updateButton();
    button.title = group === 'staged' ? strings.unstageHunk : strings.stageHunk;
    button.addEventListener('click', () => {
      const common = { v: PROTOCOL_VERSION, requestId: nextId(), repoId: state.selectedRepoId };
      if (selection.size > 0) {
        vscode.postMessage({
          ...common,
          type: 'hunk.applyLines',
          payload: { path, group, hunkIndex, lines: [...selection] },
        });
      } else {
        vscode.postMessage({ ...common, type: 'hunk.apply', payload: { path, group, hunkIndex } });
      }
    });
    title.append(button);
  }

  const body = document.createElement('div');
  body.className = 'hunk-body';
  block.append(title, body);

  return {
    block,
    append(line: string): void {
      bodyIndex += 1;
      const lineElement = document.createElement('span');
      lineElement.className =
        line.startsWith('+') ? 'line-add' : line.startsWith('-') ? 'line-del' : 'line-ctx';
      lineElement.textContent = `${line}\n`;
      if (canApply && (line.startsWith('+') || line.startsWith('-'))) {
        const index = bodyIndex;
        lineElement.classList.add('line-selectable');
        lineElement.tabIndex = 0;
        lineElement.setAttribute('role', 'checkbox');
        lineElement.setAttribute('aria-checked', 'false');
        lineElement.setAttribute('aria-label', format(strings.selectLine, bodyIndex + 1));
        lineElement.title = strings.selectLineTitle;
        const toggle = (): void => {
          if (selection.has(index)) selection.delete(index);
          else selection.add(index);
          const selectedNow = selection.has(index);
          lineElement.classList.toggle('line-selected', selectedNow);
          lineElement.setAttribute('aria-checked', selectedNow ? 'true' : 'false');
          updateButton();
        };
        lineElement.addEventListener('click', toggle);
        lineElement.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggle();
          }
        });
      }
      body.append(lineElement);
    },
  };
}

function appendPlain(text: string): void {
  const note = document.createElement('div');
  note.className = 'diff-note';
  note.textContent = text;
  diffPreview.append(note);
}

function setStatus(text: string, kind?: 'error'): void {
  statusLine.textContent = text;
  statusLine.classList.toggle('error', kind === 'error');
}

function setBusy(busy: boolean, label?: string): void {
  if (busy) {
    setStatus(label ?? strings.working);
    statusLine.classList.add('busy');
  } else {
    statusLine.classList.remove('busy');
  }
}

function format(template: string, ...values: (string | number)[]): string {
  return values.reduce<string>((text, value, index) => text.replace(`{${index}}`, String(value)), template);
}

let requestSeq = 0;
function nextId(): string {
  return `commit-web-${++requestSeq}`;
}

function required<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing webview element #${id}`);
  return element as T;
}

vscode.postMessage({ v: PROTOCOL_VERSION, requestId: nextId(), type: 'ready', payload: {} });
