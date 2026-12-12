/**
 * Multi-step Git operations are stateful and can span commands and VS Code
 * sessions. This union is deliberately small for Phase 1: it only models what
 * the built-in Git API can report reliably today. Detection must always come
 * from Git state, never from a UI button the user clicked.
 */
export type OperationState =
  | { kind: 'idle' }
  | { kind: 'merge'; conflicts: number }
  | { kind: 'rebase'; conflicts: number; currentCommit?: string }
  | { kind: 'cherry-pick'; conflicts: number }
  | { kind: 'revert'; conflicts: number }
  | { kind: 'sequencer'; conflicts: number };

export function operationLabel(state: OperationState): string {
  switch (state.kind) {
    case 'idle':
      return '';
    case 'merge':
      return state.conflicts > 0 ? `Merging (${state.conflicts} conflicts)` : 'Merging';
    case 'rebase':
      return state.conflicts > 0 ? `Rebasing (${state.conflicts} conflicts)` : 'Rebasing';
    case 'cherry-pick':
      return state.conflicts > 0 ? `Cherry-picking (${state.conflicts} conflicts)` : 'Cherry-picking';
    case 'revert':
      return state.conflicts > 0 ? `Reverting (${state.conflicts} conflicts)` : 'Reverting';
    case 'sequencer':
      return state.conflicts > 0 ? `Sequencer (${state.conflicts} conflicts)` : 'Sequencer';
  }
}
