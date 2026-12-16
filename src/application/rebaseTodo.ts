import type { ParsedLogEntry } from '../git/parsers/log';

export type RebaseAction = 'pick' | 'edit' | 'squash' | 'fixup' | 'drop' | 'reword';

/** Quotes a value for a POSIX shell single-quoted string. */
export function escapeSingleQuotes(value: string): string {
  return value.replace(/'/g, `'\\''`);
}

/**
 * Builds the interactive rebase todo list (oldest commit first).
 *
 * Reword is implemented as `pick` followed by an `exec` amend that reads the
 * new message from a file: the message never becomes part of the shell
 * command, and no editor is involved.
 */
export function buildRebaseTodo(
  commits: readonly ParsedLogEntry[],
  actions: ReadonlyMap<string, RebaseAction>,
  messageFileFor: (hash: string) => string,
): string[] {
  const lines: string[] = [];
  for (const commit of commits) {
    const action = actions.get(commit.hash) ?? 'pick';
    const subject = commit.message.split('\n')[0] ?? '';
    if (action === 'reword') {
      lines.push(`pick ${commit.hash} ${subject}`);
      lines.push(
        `exec git commit --amend --no-verify --no-edit -F '${escapeSingleQuotes(messageFileFor(commit.hash))}'`,
      );
    } else {
      lines.push(`${action} ${commit.hash} ${subject}`);
    }
  }
  return lines;
}

export function summarizeActions(actions: ReadonlyMap<string, RebaseAction>): string {
  const counts = new Map<RebaseAction, number>();
  for (const action of actions.values()) counts.set(action, (counts.get(action) ?? 0) + 1);
  return [...counts].map(([action, count]) => `${count} ${action}`).join(', ');
}

/** Returns a copy with one item moved; out-of-range moves are no-ops. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from === to || from < 0 || to < 0 || from >= next.length || to >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}

/**
 * Validates a todo list: at least one commit must remain, and the first
 * remaining entry cannot squash/fixup into nothing.
 */
export function validateTodo(todo: readonly string[]): string | undefined {
  const kept = todo.filter((line) => !line.startsWith('drop ') && !line.startsWith('exec '));
  if (kept.length === 0) return 'Cannot drop every commit in the rebase.';
  const first = kept[0] as string;
  if (first.startsWith('squash ') || first.startsWith('fixup ')) {
    return 'The first remaining commit cannot be squashed or fixed up: there is no previous commit.';
  }
  return undefined;
}
