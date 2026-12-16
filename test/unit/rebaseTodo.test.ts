import { describe, expect, it } from 'vitest';
import {
  buildRebaseTodo,
  escapeSingleQuotes,
  moveItem,
  summarizeActions,
  validateTodo,
  type RebaseAction,
} from '../../src/application/rebaseTodo';
import type { ParsedLogEntry } from '../../src/git/parsers/log';

function entry(hash: string, message: string): ParsedLogEntry {
  return {
    hash,
    parents: [],
    authorName: 'A',
    authorDate: 0,
    commitDate: 0,
    message,
    decorations: [],
  };
}

const COMMITS = [entry('aaa', 'first'), entry('bbb', 'second\n\nbody')];

describe('buildRebaseTodo', () => {
  it('writes plain actions and expands reword into pick + exec amend', () => {
    const actions = new Map<string, RebaseAction>([
      ['aaa', 'reword'],
      ['bbb', 'pick'],
    ]);
    const todo = buildRebaseTodo(COMMITS, actions, (hash) => `/tmp/${hash}.txt`);
    expect(todo[0]).toBe('pick aaa first');
    expect(todo[1]).toBe("exec git commit --amend --no-verify --no-edit -F '/tmp/aaa.txt'");
    expect(todo[2]).toBe('pick bbb second');
  });

  it('keeps drop/squash/fixup/edit lines', () => {
    const actions = new Map<string, RebaseAction>([
      ['aaa', 'drop'],
      ['bbb', 'squash'],
    ]);
    expect(buildRebaseTodo(COMMITS, actions, () => '')).toEqual(['drop aaa first', 'squash bbb second']);
  });

  it('escapes single quotes in message file paths', () => {
    expect(escapeSingleQuotes("/tmp/it's/msg.txt")).toBe("/tmp/it'\\''s/msg.txt");
    const actions = new Map<string, RebaseAction>([['aaa', 'reword']]);
    const todo = buildRebaseTodo([COMMITS[0]!], actions, () => "/tmp/it's/msg.txt");
    expect(todo[1]).toContain("-F '/tmp/it'\\''s/msg.txt'");
  });
});

describe('summarizeActions', () => {
  it('counts actions', () => {
    const actions = new Map<string, RebaseAction>([
      ['a', 'pick'],
      ['b', 'pick'],
      ['c', 'drop'],
    ]);
    expect(summarizeActions(actions)).toBe('2 pick, 1 drop');
  });
});

describe('validateTodo', () => {
  it('rejects an all-drop todo', () => {
    expect(validateTodo(['drop aaa', 'drop bbb'])).toMatch(/Cannot drop every commit/);
  });

  it('rejects a leading squash/fixup', () => {
    expect(validateTodo(['pick aaa', 'squash bbb'])).toBeUndefined();
    expect(validateTodo(['drop aaa', 'squash bbb'])).toMatch(/first remaining commit/);
    expect(validateTodo(['fixup bbb'])).toMatch(/first remaining commit/);
  });

  it('accepts reword exec lines after a leading pick', () => {
    expect(validateTodo(['pick aaa', "exec git commit --amend -F '/tmp/a.txt'", 'pick bbb'])).toBeUndefined();
  });
});

describe('moveItem', () => {
  it('moves items up and down', () => {
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
  });

  it('is a no-op for invalid or identical positions', () => {
    expect(moveItem(['a', 'b'], 0, 0)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], -1, 1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
  });
});
