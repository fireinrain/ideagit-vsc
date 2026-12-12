import { describe, expect, it } from 'vitest';
import {
  assignPath,
  assignPaths,
  createChangelist,
  DEFAULT_CHANGELIST_ID,
  deleteChangelist,
  emptyChangelists,
  listIdForPath,
  migrateRenamedPaths,
  renameChangelist,
  setActiveChangelist,
  stagedPathsOutsideChangelist,
} from '../../src/domain/changelist/changelistState';

const NOW = 1_700_000_000_000;

describe('changelist state', () => {
  it('starts with a default changelist', () => {
    const state = emptyChangelists(NOW);
    expect(state.lists).toHaveLength(1);
    expect(state.lists[0]).toMatchObject({ id: DEFAULT_CHANGELIST_ID, isDefault: true });
    expect(state.activeId).toBe(DEFAULT_CHANGELIST_ID);
    expect(listIdForPath(state, 'src/a.ts')).toBe(DEFAULT_CHANGELIST_ID);
  });

  it('creates, renames and activates changelists', () => {
    let state = createChangelist(emptyChangelists(NOW), '  Feature A ', 'cl-1', NOW);
    expect(state.lists.find((list) => list.id === 'cl-1')?.name).toBe('Feature A');
    expect(() => createChangelist(state, 'feature a', 'cl-2', NOW)).toThrow(/already exists/);
    state = renameChangelist(state, 'cl-1', 'Feature B', NOW);
    expect(state.lists.find((list) => list.id === 'cl-1')?.name).toBe('Feature B');
    state = setActiveChangelist(state, 'cl-1');
    expect(state.activeId).toBe('cl-1');
    expect(() => renameChangelist(state, 'cl-1', 'Default Changelist', NOW)).toThrow(/already exists/);
  });

  it('assigns paths without touching anything but metadata', () => {
    let state = createChangelist(emptyChangelists(NOW), 'Feature', 'cl-1', NOW);
    state = assignPath(state, 'src/a.ts', 'cl-1');
    expect(listIdForPath(state, 'src/a.ts')).toBe('cl-1');
    state = assignPath(state, 'src/a.ts', DEFAULT_CHANGELIST_ID);
    expect(listIdForPath(state, 'src/a.ts')).toBe(DEFAULT_CHANGELIST_ID);
    expect(state.assignments).toEqual({});
    expect(() => assignPath(state, 'src/b.ts', 'missing')).toThrow(/not found/);
  });

  it('migrates assignments across renames and keeps the newest path assignment', () => {
    let state = createChangelist(emptyChangelists(NOW), 'Feature', 'cl-1', NOW);
    state = createChangelist(state, 'Other', 'cl-2', NOW);
    state = assignPath(state, 'old.ts', 'cl-1');
    state = migrateRenamedPaths(state, [{ from: 'old.ts', to: 'new.ts' }]);
    expect(listIdForPath(state, 'new.ts')).toBe('cl-1');
    expect(state.assignments['old.ts']).toBeUndefined();

    // An existing assignment for the target path wins.
    state = assignPath(state, 'other.ts', 'cl-2');
    state = migrateRenamedPaths(state, [{ from: 'new.ts', to: 'other.ts' }]);
    expect(state.assignments['other.ts']).toBe('cl-2');
    expect(state.assignments['new.ts']).toBeUndefined();
  });

  it('moves files to the default list when a changelist is deleted', () => {    let state = createChangelist(emptyChangelists(NOW), 'Feature', 'cl-1', NOW);
    state = assignPath(state, 'a.ts', 'cl-1');
    state = setActiveChangelist(state, 'cl-1');
    state = deleteChangelist(state, 'cl-1', NOW);
    expect(state.lists.map((list) => list.id)).toEqual([DEFAULT_CHANGELIST_ID]);
    expect(state.activeId).toBe(DEFAULT_CHANGELIST_ID);
    expect(listIdForPath(state, 'a.ts')).toBe(DEFAULT_CHANGELIST_ID);
    expect(() => deleteChangelist(state, DEFAULT_CHANGELIST_ID, NOW)).toThrow(/cannot be deleted/);
  });

  it('finds staged paths outside the selected changelist', () => {
    let state = createChangelist(emptyChangelists(NOW), 'Feature', 'cl-1', NOW);
    state = assignPath(state, 'a.ts', 'cl-1');
    expect(stagedPathsOutsideChangelist(state, ['a.ts', 'b.ts'], 'cl-1')).toEqual(['b.ts']);
    expect(stagedPathsOutsideChangelist(state, ['a.ts'], DEFAULT_CHANGELIST_ID)).toEqual(['a.ts']);
    expect(stagedPathsOutsideChangelist(state, ['b.ts'], DEFAULT_CHANGELIST_ID)).toEqual([]);
  });

  it('assigns several paths at once', () => {
    let state = createChangelist(emptyChangelists(NOW), 'Feature', 'cl-1', NOW);
    state = assignPaths(state, ['a.ts', 'b.ts'], 'cl-1');
    expect(listIdForPath(state, 'a.ts')).toBe('cl-1');
    expect(listIdForPath(state, 'b.ts')).toBe('cl-1');
  });
});
