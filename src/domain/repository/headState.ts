/**
 * HEAD can be attached (on a branch), detached (directly at a commit) or
 * unborn (fresh repository with no first commit yet).
 */
export type HeadState =
  | { kind: 'attached'; branchName: string; commit: string }
  | { kind: 'detached'; commit: string }
  | { kind: 'unborn'; branchName: string };

export function headLabel(head: HeadState): string {
  switch (head.kind) {
    case 'attached':
      return head.branchName;
    case 'detached':
      return `detached @ ${head.commit.slice(0, 8)}`;
    case 'unborn':
      return `${head.branchName} (no commits yet)`;
  }
}
