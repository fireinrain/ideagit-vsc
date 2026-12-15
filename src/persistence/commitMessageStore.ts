import type { MementoLike } from './memento';

const STORAGE_KEY = 'ideagit.commitMessages.v1';
const LIMIT = 20;

/** Recently used commit messages, newest first, de-duplicated and bounded. */
export class CommitMessageStore {
  constructor(private readonly memento: MementoLike) {}

  list(): string[] {
    const stored = this.memento.get<unknown>(STORAGE_KEY, []);
    if (!Array.isArray(stored)) return [];
    return stored.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }

  async add(message: string): Promise<void> {
    const trimmed = message.trim();
    if (!trimmed) return;
    const next = [trimmed, ...this.list().filter((item) => item !== trimmed)].slice(0, LIMIT);
    await this.memento.update(STORAGE_KEY, next);
  }
}
