import './styles.css';
import type { BranchItem, CommitListEntry, HostToWebview, LogStrings } from '../../protocol/messages';
import type { DagRow } from '../../domain/commit/dagLayout';
import type { LogFilter } from '../../domain/commit/logFilter';
import { EMPTY_TREE_HASH } from '../../domain/commit/emptyTree';
import { PROTOCOL_VERSION } from '../../protocol/messages';
import { icon, initIcons } from '../shared/icons';
import { measureHeight } from '../shared/layout';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();

// Provided by the host on init; rendering only happens after that.
let strings: LogStrings;

const LANE_WIDTH = 12;
// The real row height is measured from CSS after the DOM exists; this default
// only covers the first paint.
let ROW_HEIGHT = 32;
const NODE_RADIUS = 3.5;
const LANE_COLORS = 8;

interface FileEntry {
  path: string;
  status: string;
  originalPath?: string;
}

interface State {
  selectedRepoId?: string;
  branches: BranchItem[];
  commits: CommitListEntry[];
  selectedHash?: string;
  selectedParent?: string;
  selectedFile?: string;
  files: FileEntry[];
  hasMore: boolean;
  loading: boolean;
}

const state: State = {
  branches: [],
  commits: [],
  files: [],
  hasMore: false,
  loading: false,
};

const repoSelect = required<HTMLSelectElement>('repo-select');
const headLabel = required('head-label');
const operationLabel = required('operation-label');
const refreshButton = required<HTMLButtonElement>('refresh');
const filterText = required<HTMLInputElement>('filter-text');
const filterAuthor = required<HTMLInputElement>('filter-author');
const filterBranch = required<HTMLSelectElement>('filter-branch');
const filterPath = required<HTMLInputElement>('filter-path');
const filterRange = required<HTMLInputElement>('filter-range');
const filterOrder = required<HTMLSelectElement>('filter-order');
const filterFirstParent = required<HTMLInputElement>('filter-first-parent');
const filterSince = required<HTMLInputElement>('filter-since');
const filterUntil = required<HTMLInputElement>('filter-until');
const filterRegex = required<HTMLInputElement>('filter-regex');
const filterHideMerges = required<HTMLInputElement>('filter-hide-merges');
const filterChips = required('filter-chips');
const filterClear = required<HTMLButtonElement>('filter-clear');
const branchesList = required('branches');
const commitList = required('commit-list');
const listFooter = required('list-footer');

// Windowed rendering: the spacer holds the full scroll height while only the
// visible rows (plus a buffer) are mounted. ROW_HEIGHT is shared with the DAG.
const ROW_BUFFER = 8;
const commitSpacer = document.createElement('div');
commitSpacer.className = 'commit-spacer';
const commitRows = document.createElement('div');
commitRows.className = 'commit-rows';
commitList.replaceChildren(commitSpacer, commitRows);
ROW_HEIGHT = measureHeight('commit-row', commitList, ROW_HEIGHT);
let renderedStart = -1;
let renderedEnd = -1;
let virtualFrame: number | undefined;

function scheduleVirtualRender(): void {
  if (virtualFrame !== undefined) return;
  virtualFrame = requestAnimationFrame(() => {
    virtualFrame = undefined;
    updateVirtualList();
  });
}

function updateVirtualList(force = false): void {
  const total = state.commits.length;
  commitSpacer.style.height = `${total * ROW_HEIGHT}px`;
  const scrollTop = commitList.scrollTop;
  const viewport = commitList.clientHeight || 1;
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - ROW_BUFFER);
  const end = Math.min(total, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + ROW_BUFFER);
  if (!force && start === renderedStart && end === renderedEnd) return;
  renderedStart = start;
  renderedEnd = end;
  commitRows.style.transform = `translateY(${start * ROW_HEIGHT}px)`;
  commitRows.replaceChildren();
  if (total === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = strings.noCommits;
    commitRows.append(empty);
    return;
  }
  for (let index = start; index < end; index++) {
    const commit = state.commits[index];
    if (commit) commitRows.append(createCommitRow(commit));
  }
}
const detailsMessage = required('details-message');
const detailsMeta = required('details-meta');
const parentSwitch = required('parent-switch');
const filesList = required<HTMLUListElement>('files');
const diffTitle = required('diff-title');
const diffPreview = required<HTMLPreElement>('diff-preview');
const openDiffButton = required<HTMLButtonElement>('open-diff');
const statusLine = required('status');
const commitMenu = required('commit-menu');
const app = required('app');
const verticalSplitter = required('splitter-vertical');
const horizontalSplitter = required('splitter-horizontal');

initIcons();

const MIN_RIGHT_WIDTH = 220;
const MAX_RIGHT_WIDTH = 900;
const MIN_DIFF_HEIGHT = 80;
const MAX_DIFF_HEIGHT = 800;

let rightPaneWidth = 340;
let diffHeight = 220;
let persistTimer: ReturnType<typeof setTimeout> | undefined;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function applyLayout(): void {
  app.style.setProperty('--right-pane-width', `${Math.round(rightPaneWidth)}px`);
  app.style.setProperty('--diff-height', `${Math.round(diffHeight)}px`);
}

function initLayout(layout?: Record<string, number>): void {
  if (layout) {
    const width = layout['rightPaneWidth'];
    const height = layout['diffHeight'];
    if (typeof width === 'number') rightPaneWidth = clamp(width, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH);
    if (typeof height === 'number') diffHeight = clamp(height, MIN_DIFF_HEIGHT, MAX_DIFF_HEIGHT);
  }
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
      payload: { panes: { rightPaneWidth: Math.round(rightPaneWidth), diffHeight: Math.round(diffHeight) } },
    });
  }, 300);
}

function attachSplitter(
  element: HTMLElement,
  axis: 'x' | 'y',
  getValue: () => number,
  setValue: (value: number) => void,
): void {
  element.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    const start = axis === 'x' ? event.clientX : event.clientY;
    const initial = getValue();
    element.setPointerCapture(event.pointerId);
    const onMove = (moveEvent: PointerEvent): void => {
      const delta = (axis === 'x' ? moveEvent.clientX : moveEvent.clientY) - start;
      // Dragging left/up grows the adjacent pane.
      setValue(initial - delta);
      applyLayout();
    };
    const onUp = (): void => {
      element.removeEventListener('pointermove', onMove);
      element.removeEventListener('pointerup', onUp);
      element.removeEventListener('pointercancel', onUp);
      persistLayout();
    };
    element.addEventListener('pointermove', onMove);
    element.addEventListener('pointerup', onUp);
    element.addEventListener('pointercancel', onUp);
  });

  element.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 64 : 16;
    let delta = 0;
    if (axis === 'x' && event.key === 'ArrowLeft') delta = step;
    else if (axis === 'x' && event.key === 'ArrowRight') delta = -step;
    else if (axis === 'y' && event.key === 'ArrowUp') delta = step;
    else if (axis === 'y' && event.key === 'ArrowDown') delta = -step;
    if (delta === 0) return;
    event.preventDefault();
    setValue(getValue() + delta);
    applyLayout();
    persistLayout();
  });
}

attachSplitter(verticalSplitter, 'x', () => rightPaneWidth, (value) => {
  rightPaneWidth = clamp(value, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH);
});
attachSplitter(horizontalSplitter, 'y', () => diffHeight, (value) => {
  diffHeight = clamp(value, MIN_DIFF_HEIGHT, MAX_DIFF_HEIGHT);
});
applyLayout();

window.addEventListener('message', (event: MessageEvent<HostToWebview>) => {
  const message = event.data;
  switch (message.type) {
    case 'init':
      strings = message.payload.strings;
      renderInit(message.payload.repos, message.payload.selectedRepoId, message.payload.branches);
      initLayout(message.payload.layout);
      break;
    case 'log.page':
      renderLogPage(message.payload.commits, message.payload.reset, message.payload.hasMore);
      break;
    case 'commit.details':
      renderDetails(message.payload);
      break;
    case 'diff.preview':
      renderDiff(message.payload);
      break;
    case 'repo.snapshot':
      headLabel.textContent = message.payload.headLabel;
      operationLabel.textContent = message.payload.operationLabel;
      operationLabel.hidden = message.payload.operationLabel.length === 0;
      setStatus(
        `${message.payload.changes.index} staged · ${message.payload.changes.workingTree} unstaged · ${message.payload.changes.untracked} untracked · ${message.payload.changes.merge} conflicted`,
      );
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
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'repo.select',
    payload: { repoId: repoSelect.value },
  });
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

let filterTimer: ReturnType<typeof setTimeout> | undefined;
const postFilter = (): void => {
  renderChips();
  const filter = currentFilter();
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'log.query',
    repoId: state.selectedRepoId,
    payload: { filter },
  });
};
const applyFilterDebounced = (): void => {
  if (filterTimer) clearTimeout(filterTimer);
  filterTimer = setTimeout(postFilter, 300);
};

filterText.addEventListener('input', applyFilterDebounced);
filterAuthor.addEventListener('input', applyFilterDebounced);
filterPath.addEventListener('input', applyFilterDebounced);
filterRange.addEventListener('input', applyFilterDebounced);
filterOrder.addEventListener('change', postFilter);
filterFirstParent.addEventListener('change', postFilter);
filterBranch.addEventListener('change', postFilter);
filterSince.addEventListener('change', postFilter);
filterUntil.addEventListener('change', postFilter);
filterRegex.addEventListener('change', postFilter);
filterHideMerges.addEventListener('change', postFilter);
filterClear.addEventListener('click', () => {
  filterText.value = '';
  filterAuthor.value = '';
  filterBranch.value = '';
  filterPath.value = '';
  filterRange.value = '';
  filterOrder.value = 'date';
  filterFirstParent.checked = false;
  filterSince.value = '';
  filterUntil.value = '';
  filterRegex.checked = false;
  filterHideMerges.checked = false;
  renderBranches();
  postFilter();
});

commitList.addEventListener('scroll', () => {
  scheduleVirtualRender();
  if (state.loading || !state.hasMore) return;
  if (commitList.scrollTop + commitList.clientHeight >= commitList.scrollHeight - 200) {
    state.loading = true;
    vscode.postMessage({
      v: PROTOCOL_VERSION,
      requestId: nextId(),
      type: 'log.loadMore',
      repoId: state.selectedRepoId,
      payload: {},
    });
  }
});

window.addEventListener('resize', () => {
  ROW_HEIGHT = measureHeight('commit-row', commitList, ROW_HEIGHT);
  updateVirtualList(true);
});

openDiffButton.addEventListener('click', () => {
  if (!state.selectedHash || !state.selectedParent || !state.selectedFile) return;
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'diff.open',
    repoId: state.selectedRepoId,
    payload: { hash: state.selectedHash, parentHash: state.selectedParent, path: state.selectedFile },
  });
});

commitList.addEventListener('contextmenu', (event) => {
  const row = (event.target as HTMLElement).closest<HTMLElement>('.commit-row');
  const hash = row?.dataset['hash'];
  if (!hash) return;
  event.preventDefault();
  openCommitMenu(hash, event.clientX, event.clientY);
});

document.addEventListener('click', (event) => {
  if (!commitMenu.contains(event.target as Node)) closeCommitMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeCommitMenu();
});
window.addEventListener('blur', closeCommitMenu);

interface MenuItem {
  label: string;
  action:
    | 'copyHash'
    | 'checkout'
    | 'createBranch'
    | 'interactiveRebase'
    | 'createTag'
    | 'resetHere'
    | 'compareWithLocal'
    | 'openRemoteCommit';
}

function menuItems(): MenuItem[] {
  return [
    { label: strings.menuCopyHash, action: 'copyHash' },
    { label: strings.menuCheckout, action: 'checkout' },
    { label: strings.menuNewBranch, action: 'createBranch' },
    { label: strings.menuCreateTag, action: 'createTag' },
    { label: strings.menuInteractiveRebase, action: 'interactiveRebase' },
    { label: strings.menuResetHere, action: 'resetHere' },
    { label: strings.menuCompareWithLocal, action: 'compareWithLocal' },
    { label: strings.menuOpenOnRemote, action: 'openRemoteCommit' },
  ];
}

interface MenuEntry {
  label: string;
  run: () => void;
}

function openMenu(entries: MenuEntry[], x: number, y: number): void {
  commitMenu.replaceChildren();
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'context-menu-item';
    button.setAttribute('role', 'menuitem');
    button.textContent = entry.label;
    button.addEventListener('click', () => {
      closeCommitMenu();
      entry.run();
    });
    commitMenu.append(button);
  }
  commitMenu.hidden = false;
  const rect = commitMenu.getBoundingClientRect();
  commitMenu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 4))}px`;
  commitMenu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))}px`;
  commitMenu.querySelector<HTMLButtonElement>('.context-menu-item')?.focus();
}

commitMenu.addEventListener('keydown', (event) => {
  const items = [...commitMenu.querySelectorAll<HTMLButtonElement>('.context-menu-item')];
  if (items.length === 0) return;
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const next =
      event.key === 'ArrowDown' ? (current + 1) % items.length : (current - 1 + items.length) % items.length;
    items[next]?.focus();
  }
});

function openCommitMenu(hash: string, x: number, y: number): void {
  openMenu(
    menuItems().map((item) => ({
      label: item.label,
      run: () => {
        vscode.postMessage({
          v: PROTOCOL_VERSION,
          requestId: nextId(),
          type: 'commit.action',
          repoId: state.selectedRepoId,
          payload: { hash, action: item.action },
        });
      },
    })),
    x,
    y,
  );
}

function closeCommitMenu(): void {
  commitMenu.hidden = true;
  commitMenu.replaceChildren();
}

function currentFilter(): LogFilter {
  const filter: LogFilter = {};
  if (filterText.value.trim()) filter.text = filterText.value.trim();
  if (filterAuthor.value.trim()) filter.author = filterAuthor.value.trim();
  if (filterBranch.value) filter.branch = filterBranch.value;
  if (filterPath.value.trim()) filter.path = filterPath.value.trim();
  if (filterRange.value.trim()) filter.range = filterRange.value.trim();
  if (filterOrder.value === 'topo') filter.order = 'topo';
  if (filterFirstParent.checked) filter.firstParent = true;
  if (filterSince.value) filter.since = filterSince.value;
  if (filterUntil.value) filter.until = filterUntil.value;
  if (filterRegex.checked) filter.regex = true;
  if (filterHideMerges.checked) filter.hideMerges = true;
  return filter;
}

interface FilterChip {
  label: string;
  clear: () => void;
}

function activeChips(): FilterChip[] {
  const chips: FilterChip[] = [];
  const add = (label: string, clear: () => void): void => {
    chips.push({ label, clear });
  };
  if (filterText.value.trim()) add(`message: ${filterText.value.trim()}`, () => (filterText.value = ''));
  if (filterAuthor.value.trim()) add(`author: ${filterAuthor.value.trim()}`, () => (filterAuthor.value = ''));
  if (filterBranch.value) {
    add(`branch: ${filterBranch.value}`, () => {
      filterBranch.value = '';
      renderBranches();
    });
  }
  if (filterPath.value.trim()) add(`path: ${filterPath.value.trim()}`, () => (filterPath.value = ''));
  if (filterRange.value.trim()) add(`range: ${filterRange.value.trim()}`, () => (filterRange.value = ''));
  if (filterOrder.value === 'topo') {
    add('topological order', () => (filterOrder.value = 'date'));
  }
  if (filterFirstParent.checked) add('first parent', () => (filterFirstParent.checked = false));
  if (filterSince.value) add(`since: ${filterSince.value}`, () => (filterSince.value = ''));
  if (filterUntil.value) add(`until: ${filterUntil.value}`, () => (filterUntil.value = ''));
  if (filterRegex.checked) add('regex', () => (filterRegex.checked = false));
  if (filterHideMerges.checked) add('hide merges', () => (filterHideMerges.checked = false));
  return chips;
}

function renderChips(): void {
  filterChips.replaceChildren();
  for (const chip of activeChips()) {
    const element = document.createElement('span');
    element.className = 'filter-chip';
    const label = document.createElement('span');
    label.textContent = chip.label;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'chip-remove';
    remove.setAttribute('aria-label', `Remove filter ${chip.label}`);
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      chip.clear();
      postFilter();
    });
    element.append(label, remove);
    filterChips.append(element);
  }
}

function renderInit(
  repos: { repoId: string; label: string; headLabel: string }[],
  selectedRepoId: string | undefined,
  branches: BranchItem[],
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
  const current = repos.find((repo) => repo.repoId === state.selectedRepoId);
  headLabel.textContent = current?.headLabel ?? '';

  state.branches = branches;
  const previous = filterBranch.value;
  filterBranch.replaceChildren();
  const all = document.createElement('option');
  all.value = '';
  all.textContent = strings.allBranches;
  filterBranch.append(all);
  for (const branch of branches) {
    if (branch.kind === 'head') continue;
    const option = document.createElement('option');
    option.value = branch.name;
    option.textContent = branch.kind === 'remote' ? branch.name : branch.name;
    if (branch.name === previous) option.selected = true;
    filterBranch.append(option);
  }
  renderBranches();
}

function renderBranches(): void {
  branchesList.replaceChildren();
  const groups: { label: string; kind: BranchItem['kind'] }[] = [
    { label: strings.groupLocal, kind: 'branch' },
    { label: strings.groupRemote, kind: 'remote' },
    { label: strings.groupTags, kind: 'tag' },
  ];
  for (const group of groups) {
    const items = state.branches.filter((branch) => branch.kind === group.kind);
    if (items.length === 0) continue;
    const title = document.createElement('div');
    title.className = 'branch-group-title';
    title.textContent = group.label;
    branchesList.append(title);
    for (const branch of items) {
      const row = document.createElement('div');
      row.className = 'branch-row';
      if (branch.current) row.classList.add('current');
      if (filterBranch.value === branch.name) row.classList.add('selected');
      row.title = branch.current ? `${branch.name} (current) · click to filter` : `${branch.name} · click to filter`;
      const branchIcon = icon(branch.kind === 'remote' ? 'fetch' : branch.kind === 'tag' ? 'tag' : 'branch');
      const marker = document.createElement('span');
      marker.className = 'branch-marker';
      marker.textContent = branch.current ? '●' : '';
      const name = document.createElement('span');
      name.className = 'branch-name';
      name.textContent = branch.name;
      row.append(branchIcon, marker, name);
      const activateBranch = (): void => {
        filterBranch.value = filterBranch.value === branch.name ? '' : branch.name;
        renderBranches();
        postFilter();
      };
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-label', `Filter log by branch ${branch.name}`);
      row.addEventListener('click', activateBranch);
      row.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateBranch();
        }
      });
      branchesList.append(row);
    }
  }
}

function renderLogPage(commits: CommitListEntry[], reset: boolean, hasMore: boolean): void {
  state.hasMore = hasMore;
  state.loading = false;
  listFooter.hidden = !hasMore;
  if (reset) {
    state.commits = [];
    commitList.scrollTop = 0;
  }
  state.commits.push(...commits);
  updateVirtualList(true);
}

function createCommitRow(commit: CommitListEntry): HTMLElement {
  const row = document.createElement('div');
  row.className = 'commit-row';
  if (commit.hash === state.selectedHash) row.classList.add('selected');
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', commit.hash === state.selectedHash ? 'true' : 'false');
  row.tabIndex = 0;
  row.dataset['hash'] = commit.hash;
  row.title = `${commit.hash}\n${commit.subject}\n${commit.authorName}`;
  row.addEventListener('click', () => selectCommit(commit));
  row.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectCommit(commit);
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      openCommitMenu(commit.hash, rect.left + 24, rect.top + rect.height);
    }
  });

  const dagCell = document.createElement('div');
  dagCell.className = 'dag-cell';
  dagCell.append(renderDag(commit.dag));
  row.append(dagCell);

  const subjectCell = document.createElement('div');
  subjectCell.className = 'commit-subject-cell';
  const subjectLine = document.createElement('div');
  subjectLine.className = 'commit-subject';
  for (const ref of commit.refs) {
    const badge = document.createElement('span');
    badge.className = `ref ref-${ref.kind}`;
    badge.textContent = ref.name;
    subjectLine.append(badge);
  }
  const subject = document.createElement('span');
  subject.className = 'commit-subject-text';
  subject.textContent = commit.subject;
  subjectLine.append(subject);
  const hashLine = document.createElement('div');
  hashLine.className = 'commit-sub';
  hashLine.textContent = commit.shortHash;
  subjectCell.append(subjectLine, hashLine);
  row.append(subjectCell);

  const author = document.createElement('div');
  author.className = 'commit-author';
  author.textContent = commit.authorName;
  row.append(author);

  const date = document.createElement('div');
  date.className = 'commit-date';
  date.textContent = formatShortDate(commit.authorDate);
  row.append(date);
  return row;
}

function selectCommit(commit: CommitListEntry): void {
  state.selectedHash = commit.hash;
  state.selectedParent = commit.parents[0] ?? EMPTY_TREE_HASH;
  state.selectedFile = undefined;
  for (const row of commitList.querySelectorAll<HTMLElement>('.commit-row')) {
    const isSelected = row.dataset['hash'] === commit.hash;
    row.classList.toggle('selected', isSelected);
    row.setAttribute('aria-selected', isSelected ? 'true' : 'false');
  }
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'commit.select',
    repoId: state.selectedRepoId,
    payload: { hash: commit.hash },
  });
}

function renderMessageParts(
  container: HTMLElement,
  message: string,
  parts?: { text: string; url?: string }[],
): void {
  container.replaceChildren();
  for (const part of parts ?? [{ text: message }]) {
    if (!part.url) {
      container.append(document.createTextNode(part.text));
      continue;
    }
    const link = document.createElement('a');
    link.textContent = part.text;
    link.href = '#';
    link.title = part.url;
    link.addEventListener('click', (event) => {
      event.preventDefault();
      vscode.postMessage({
        v: PROTOCOL_VERSION,
        requestId: nextId(),
        type: 'open.external',
        payload: { url: part.url },
      });
    });
    container.append(link);
  }
}

function openFileMenu(filePath: string, x: number, y: number): void {
  const hash = state.selectedHash;
  if (!hash) return;
  openMenu(
    [
      { label: strings.menuOpenFile, run: () => postFileAction(hash, filePath, 'open') },
      { label: strings.menuOpenAtRevision, run: () => postFileAction(hash, filePath, 'openAtRevision') },
      { label: strings.menuFileHistory, run: () => postFileAction(hash, filePath, 'history') },
      { label: strings.menuCopyPath, run: () => postFileAction(hash, filePath, 'copyPath') },
      { label: strings.menuOpenRemote, run: () => postFileAction(hash, filePath, 'openRemote') },
    ],
    x,
    y,
  );
}

function postFileAction(
  hash: string,
  path: string,
  action: 'open' | 'openAtRevision' | 'history' | 'copyPath' | 'openRemote',
): void {
  vscode.postMessage({
    v: PROTOCOL_VERSION,
    requestId: nextId(),
    type: 'file.action',
    repoId: state.selectedRepoId,
    payload: { hash, path, action },
  });
}

function renderDetails(payload: Extract<HostToWebview, { type: 'commit.details' }>['payload']): void {
  state.selectedHash = payload.hash;
  state.selectedParent = payload.parentHash;
  state.files = payload.files;
  detailsMessage.replaceChildren();
  renderMessageParts(detailsMessage, payload.message, payload.messageParts);
  const meta = [
    payload.hash,
    payload.authorName + (payload.authorEmail ? ` <${payload.authorEmail}>` : ''),
    formatDate(payload.authorDate),
  ];
  detailsMeta.textContent = meta.join('\n');

  parentSwitch.replaceChildren();
  if (payload.parents.length > 1) {
    parentSwitch.hidden = false;
    const label = document.createElement('span');
    label.className = 'parent-label';
    label.append(icon('merge'), document.createTextNode(strings.parentDiffAgainst));
    parentSwitch.append(label);
    payload.parents.forEach((parent, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'parent-button';
      button.textContent = `${strings.parent} ${index + 1} (${parent.slice(0, 8)})`;
      if (parent === payload.parentHash) button.classList.add('active');
      button.addEventListener('click', () => {
        for (const other of parentSwitch.querySelectorAll('.parent-button')) other.classList.remove('active');
        button.classList.add('active');
        state.selectedParent = parent;
        vscode.postMessage({
          v: PROTOCOL_VERSION,
          requestId: nextId(),
          type: 'commit.select',
          repoId: state.selectedRepoId,
          payload: { hash: payload.hash, parentHash: parent },
        });
      });
      parentSwitch.append(button);
    });
  } else {
    parentSwitch.hidden = true;
  }

  renderFiles();
  diffPreview.textContent = '';
  diffTitle.textContent = 'Diff';
  openDiffButton.disabled = true;
}

function renderFiles(): void {
  filesList.replaceChildren();
  for (const file of state.files) {
    const item = document.createElement('li');
    item.className = 'file-row';
    if (file.path === state.selectedFile) item.classList.add('selected');
    const badge = document.createElement('span');
    badge.className = 'file-status';
    badge.textContent = file.status;
    const name = document.createElement('span');
    name.className = 'file-path';
    name.textContent = file.originalPath ? `${file.originalPath} → ${file.path}` : file.path;
    item.append(badge, name);
    const activateFile = (): void => {
      state.selectedFile = file.path;
      renderFiles();
      if (!state.selectedHash || !state.selectedParent) return;
      vscode.postMessage({
        v: PROTOCOL_VERSION,
        requestId: nextId(),
        type: 'file.select',
        repoId: state.selectedRepoId,
        payload: { hash: state.selectedHash, parentHash: state.selectedParent, path: file.path },
      });
    };
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.setAttribute('aria-label', `Open diff for ${file.path}`);
    item.addEventListener('click', activateFile);
    item.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      openFileMenu(file.path, event.clientX, event.clientY);
    });
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activateFile();
      } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        const rect = item.getBoundingClientRect();
        openFileMenu(file.path, rect.left + 24, rect.top + rect.height);
      }
    });
    filesList.append(item);
  }
}

function renderDiff(payload: Extract<HostToWebview, { type: 'diff.preview' }>['payload']): void {
  state.selectedFile = payload.path;
  renderFiles();
  diffTitle.textContent = payload.path;
  if (payload.binary) {
    diffPreview.textContent = strings.binaryDiffUnavailable;
  } else if (!payload.patch) {
    diffPreview.textContent = strings.noTextualChanges;
  } else {
    diffPreview.textContent = payload.patch + (payload.truncated ? `\n\n${strings.diffTruncated}` : '');
  }
  openDiffButton.disabled = false;
}

function renderDag(row: DagRow): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const height = ROW_HEIGHT;
  const laneCount = Math.max(row.laneCount, 1);
  svg.setAttribute('width', String(laneCount * LANE_WIDTH + 4));
  svg.setAttribute('height', String(height));
  svg.setAttribute('class', 'dag');

  const x = (lane: number): number => lane * LANE_WIDTH + 8;
  const midY = height / 2;

  for (const lane of row.incoming) {
    if (lane === row.nodeLane) {
      svg.append(dagLine(x(lane), 0, x(lane), midY, lane));
    } else if (row.joins.includes(lane)) {
      svg.append(dagPath(`M ${x(lane)} 0 Q ${x(lane)} ${midY} ${x(row.nodeLane)} ${midY}`, lane));
    } else if (row.outgoing.includes(lane)) {
      svg.append(dagLine(x(lane), 0, x(lane), height, lane));
    }
  }

  for (const lane of row.edges) {
    if (lane === row.nodeLane) {
      svg.append(dagLine(x(row.nodeLane), midY, x(lane), height, lane));
    } else {
      svg.append(dagPath(`M ${x(row.nodeLane)} ${midY} Q ${x(lane)} ${midY} ${x(lane)} ${height}`, lane));
    }
  }

  const node = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  node.setAttribute('cx', String(x(row.nodeLane)));
  node.setAttribute('cy', String(midY));
  node.setAttribute('r', String(NODE_RADIUS));
  node.setAttribute('class', 'dag-node');
  node.setAttribute('fill', laneColor(row.nodeLane));
  svg.append(node);
  return svg;
}

function dagLine(x1: number, y1: number, x2: number, y2: number, lane: number): SVGLineElement {
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('x1', String(x1));
  line.setAttribute('y1', String(y1));
  line.setAttribute('x2', String(x2));
  line.setAttribute('y2', String(y2));
  line.setAttribute('stroke', laneColor(lane));
  line.setAttribute('stroke-width', '1.5');
  return line;
}

function dagPath(d: string, lane: number): SVGPathElement {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', laneColor(lane));
  path.setAttribute('stroke-width', '1.5');
  return path;
}

function laneColor(lane: number): string {
  return `var(--lane-${lane % LANE_COLORS})`;
}

function setStatus(text: string, kind?: 'error'): void {
  statusLine.textContent = text;
  statusLine.classList.toggle('error', kind === 'error');
}

function setBusy(busy: boolean, label?: string): void {
  if (busy) {
    setStatus(label ?? 'Working…');
    statusLine.classList.add('busy');
  } else {
    statusLine.classList.remove('busy');
  }
}

function formatDate(ms: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleString();
}

function formatShortDate(ms: number): string {
  if (!ms) return '';
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    year: sameYear ? undefined : 'numeric',
    month: 'short',
    day: '2-digit',
  });
}

let requestSeq = 0;
function nextId(): string {
  return `web-${++requestSeq}`;
}

function required<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing webview element #${id}`);
  return element as T;
}

vscode.postMessage({ v: PROTOCOL_VERSION, requestId: nextId(), type: 'ready', payload: {} });
