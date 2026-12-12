export interface MementoLike {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void>;
}

/**
 * Persists webview pane sizes in workspaceState so layouts survive panel
 * recreation and window reloads.
 */
export class LayoutStore {
  constructor(private readonly memento: MementoLike) {}

  get(view: string): Record<string, number> | undefined {
    const value = this.memento.get<unknown>(`ideagit.layout.${view}`, undefined);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const result: Record<string, number> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (typeof raw === 'number' && Number.isFinite(raw)) result[key] = raw;
    }
    return Object.keys(result).length > 0 ? result : undefined;
  }

  async save(view: string, layout: Record<string, number>): Promise<void> {
    await this.memento.update(`ideagit.layout.${view}`, layout);
  }
}
