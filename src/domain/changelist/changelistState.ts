/**
 * Changelists are IDE metadata: a logical grouping of working-tree paths.
 * They are NOT the Git index. Moving a file between changelists never runs
 * `git add` and never changes repository state.
 */
export interface ChangelistRecord {
  id: string;
  name: string;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface RepositoryChangelists {
  schemaVersion: 1;
  lists: ChangelistRecord[];
  activeId: string;
  /** Normalized repository-relative POSIX path -> changelist id. */
  assignments: Record<string, string>;
}

export const DEFAULT_CHANGELIST_ID = 'default';
export const DEFAULT_CHANGELIST_NAME = 'Default Changelist';

export function emptyChangelists(now: number): RepositoryChangelists {
  return {
    schemaVersion: 1,
    lists: [
      {
        id: DEFAULT_CHANGELIST_ID,
        name: DEFAULT_CHANGELIST_NAME,
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeId: DEFAULT_CHANGELIST_ID,
    assignments: {},
  };
}

export function ensureChangelists(state: RepositoryChangelists | undefined, now: number): RepositoryChangelists {
  if (!state || state.schemaVersion !== 1 || state.lists.length === 0) return emptyChangelists(now);
  if (!state.lists.some((list) => list.isDefault)) return emptyChangelists(now);
  return state;
}

export function findList(state: RepositoryChangelists, id: string): ChangelistRecord | undefined {
  return state.lists.find((list) => list.id === id);
}

export function listIdForPath(state: RepositoryChangelists, path: string): string {
  const assigned = state.assignments[path];
  return assigned && findList(state, assigned) ? assigned : DEFAULT_CHANGELIST_ID;
}

export function createChangelist(
  state: RepositoryChangelists,
  name: string,
  id: string,
  now: number,
): RepositoryChangelists {
  const trimmed = normalizeName(name);
  assertUniqueName(state, trimmed);
  return {
    ...state,
    lists: [...state.lists, { id, name: trimmed, isDefault: false, createdAt: now, updatedAt: now }],
  };
}

export function renameChangelist(
  state: RepositoryChangelists,
  id: string,
  name: string,
  now: number,
): RepositoryChangelists {
  const list = findList(state, id);
  if (!list) throw new Error('Changelist not found.');
  const trimmed = normalizeName(name);
  assertUniqueName(state, trimmed, id);
  return {
    ...state,
    lists: state.lists.map((item) =>
      item.id === id ? { ...item, name: trimmed, updatedAt: now } : item,
    ),
  };
}

/** Deletes a changelist and moves its files to the default changelist. */
export function deleteChangelist(state: RepositoryChangelists, id: string, now: number): RepositoryChangelists {
  const list = findList(state, id);
  if (!list) throw new Error('Changelist not found.');
  if (list.isDefault) throw new Error('The default changelist cannot be deleted.');
  const assignments: Record<string, string> = {};
  for (const [path, listId] of Object.entries(state.assignments)) {
    if (listId !== id) assignments[path] = listId;
  }
  return {
    ...state,
    lists: state.lists
      .filter((item) => item.id !== id)
      .map((item) => (item.isDefault ? { ...item, updatedAt: now } : item)),
    activeId: state.activeId === id ? DEFAULT_CHANGELIST_ID : state.activeId,
    assignments,
  };
}

export function setActiveChangelist(state: RepositoryChangelists, id: string): RepositoryChangelists {
  if (!findList(state, id)) throw new Error('Changelist not found.');
  return { ...state, activeId: id };
}

export function assignPath(state: RepositoryChangelists, path: string, listId: string): RepositoryChangelists {
  if (!findList(state, listId)) throw new Error('Changelist not found.');
  const assignments = { ...state.assignments };
  if (listId === DEFAULT_CHANGELIST_ID) delete assignments[path];
  else assignments[path] = listId;
  return { ...state, assignments };
}

/** Assigns several paths in one state update. */
export function assignPaths(
  state: RepositoryChangelists,
  paths: readonly string[],
  listId: string,
): RepositoryChangelists {
  return paths.reduce((current, path) => assignPath(current, path, listId), state);
}

/**
 * Keeps assignments across Git renames: the old path's changelist follows the
 * file to its new path. An existing assignment for the new path wins.
 */
export function migrateRenamedPaths(
  state: RepositoryChangelists,
  renames: readonly { from: string; to: string }[],
): RepositoryChangelists {
  let changed = false;
  const assignments = { ...state.assignments };
  for (const { from, to } of renames) {
    if (from === to) continue;
    const listId = assignments[from];
    if (!listId) continue;
    if (!assignments[to]) assignments[to] = listId;
    delete assignments[from];
    changed = true;
  }
  return changed ? { ...state, assignments } : state;
}

/**
 * Staged paths that belong to another changelist than the requested one.
 * Used to block a commit that would include files the user did not select.
 */
export function stagedPathsOutsideChangelist(
  state: RepositoryChangelists,
  stagedPaths: readonly string[],
  changelistId: string,
): string[] {
  return stagedPaths.filter((path) => listIdForPath(state, path) !== changelistId);
}

function normalizeName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Changelist name is required.');
  return trimmed;
}

function assertUniqueName(state: RepositoryChangelists, name: string, exceptId?: string): void {
  const exists = state.lists.some(
    (list) => list.id !== exceptId && list.name.toLowerCase() === name.toLowerCase(),
  );
  if (exists) throw new Error(`A changelist named '${name}' already exists.`);
}
