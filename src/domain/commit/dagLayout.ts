/**
 * Incremental DAG lane assignment.
 *
 * Commits arrive in `git log` order (children before parents). The layouter is
 * stateful so that pagination can append more commits without re-laying-out the
 * already rendered rows.
 *
 * Rendering model for one row (row height = full row, node at vertical center):
 * - `incoming`: lanes with a line touching the top edge;
 * - `outgoing`: lanes with a line touching the bottom edge;
 * - `joins`: incoming lanes that curve into the node (duplicate awaits);
 * - `edges`: lanes that the node's parents continue into at the bottom edge.
 */
export interface DagCommitInput {
  hash: string;
  parents: readonly string[];
}

export interface DagRow {
  nodeLane: number;
  laneCount: number;
  incoming: number[];
  outgoing: number[];
  joins: number[];
  edges: number[];
}

export const DAG_PALETTE_SIZE = 8;

export class DagLayout {
  private lanes: (string | null)[] = [];

  push(commit: DagCommitInput): DagRow {
    const before = this.lanes.slice();
    let nodeLane = before.indexOf(commit.hash);
    if (nodeLane === -1) {
      nodeLane = this.allocate(commit.hash);
    }

    // A commit can be awaited by several lanes (two children pointing at the
    // same parent). The first occurrence owns the node; the others join it.
    const joins: number[] = [];
    for (let i = 0; i < this.lanes.length; i++) {
      if (i !== nodeLane && this.lanes[i] === commit.hash) {
        joins.push(i);
        this.lanes[i] = null;
      }
    }

    const edges: number[] = [];
    commit.parents.forEach((parent, index) => {
      const existing = this.lanes.findIndex((hash, i) => hash === parent && i !== nodeLane);
      if (index === 0) {
        if (existing !== -1) {
          // The first parent is already tracked by another lane: join it and
          // release this lane instead of duplicating the await.
          edges.push(existing);
          this.lanes[nodeLane] = null;
        } else {
          this.lanes[nodeLane] = parent;
          edges.push(nodeLane);
        }
      } else if (existing !== -1) {
        edges.push(existing);
      } else {
        edges.push(this.allocate(parent));
      }
    });

    if (commit.parents.length === 0) {
      this.lanes[nodeLane] = null;
    }

    const after = this.lanes.slice();
    const incoming = indexList(before);
    const outgoing = indexList(after);
    const laneCount = Math.max(before.length, after.length, nodeLane + 1);

    this.trimTrailing();

    return { nodeLane, laneCount, incoming, outgoing, joins, edges };
  }

  private allocate(hash: string): number {
    const free = this.lanes.indexOf(null);
    if (free !== -1) {
      this.lanes[free] = hash;
      return free;
    }
    this.lanes.push(hash);
    return this.lanes.length - 1;
  }

  private trimTrailing(): void {
    while (this.lanes.length > 0 && this.lanes[this.lanes.length - 1] === null) {
      this.lanes.pop();
    }
  }
}

function indexList(lanes: readonly (string | null)[]): number[] {
  const result: number[] = [];
  for (let i = 0; i < lanes.length; i++) {
    if (lanes[i] !== null) result.push(i);
  }
  return result;
}

export function layoutCommits(commits: readonly DagCommitInput[]): DagRow[] {
  const layout = new DagLayout();
  return commits.map((commit) => layout.push(commit));
}
