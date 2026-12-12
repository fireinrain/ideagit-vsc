import { describe, expect, it } from 'vitest';
import { DagLayout, layoutCommits } from '../../src/domain/commit/dagLayout';

describe('DagLayout', () => {
  it('keeps a linear history in one lane and closes it at the root', () => {
    const rows = layoutCommits([
      { hash: 'c', parents: ['b'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] },
    ]);
    expect(rows.map((row) => row.nodeLane)).toEqual([0, 0, 0]);
    expect(rows[0]?.edges).toEqual([0]);
    expect(rows[2]?.outgoing).toEqual([]);
    expect(rows.every((row) => row.laneCount === 1)).toBe(true);
  });

  it('assigns a second lane to a merge parent and joins back without leaks', () => {
    // Log order (children first): M -> C -> B -> A
    const rows = layoutCommits([
      { hash: 'M', parents: ['B', 'C'] },
      { hash: 'C', parents: ['A'] },
      { hash: 'B', parents: ['A'] },
      { hash: 'A', parents: [] },
    ]);
    expect(rows[0]?.nodeLane).toBe(0);
    expect(rows[0]?.edges).toEqual([0, 1]);
    expect(rows[1]?.nodeLane).toBe(1);
    expect(rows[2]?.nodeLane).toBe(0);
    // B's first parent A is already awaited in lane 1: join instead of duplicating.
    expect(rows[2]?.edges).toEqual([1]);
    expect(rows[3]?.nodeLane).toBe(1);
    expect(rows[3]?.outgoing).toEqual([]);
  });

  it('supports octopus merges with three parents', () => {
    const rows = layoutCommits([{ hash: 'M', parents: ['P1', 'P2', 'P3'] }]);
    expect(rows[0]?.edges).toEqual([0, 1, 2]);
    expect(rows[0]?.outgoing).toEqual([0, 1, 2]);
    expect(rows[0]?.laneCount).toBe(3);
  });

  it('joins duplicate awaits of the same commit', () => {
    const rows = layoutCommits([
      { hash: 'M', parents: ['A', 'A'] },
      { hash: 'A', parents: [] },
    ]);
    expect(rows[0]?.outgoing).toEqual([0, 1]);
    expect(rows[1]?.nodeLane).toBe(0);
    expect(rows[1]?.joins).toEqual([1]);
    expect(rows[1]?.outgoing).toEqual([]);
  });

  it('reuses freed lanes for new branch tips', () => {
    const layout = new DagLayout();
    layout.push({ hash: 'M', parents: ['B', 'C'] });
    layout.push({ hash: 'C', parents: [] });
    const row = layout.push({ hash: 'B', parents: [] });
    expect(row.nodeLane).toBe(0);
    expect(row.outgoing).toEqual([]);
    const fresh = layout.push({ hash: 'Z', parents: [] });
    expect(fresh.nodeLane).toBe(0);
  });

  it('is incremental: earlier rows never change when more commits are pushed', () => {
    const layout = new DagLayout();
    const first = layout.push({ hash: 'b', parents: ['a'] });
    const second = layout.push({ hash: 'a', parents: [] });
    expect(first).toMatchObject({ nodeLane: 0, edges: [0] });
    expect(second).toMatchObject({ nodeLane: 0, edges: [] });
  });
});
