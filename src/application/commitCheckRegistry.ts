import type {
  CommitCheckContext,
  CommitCheckProvider,
  CommitCheckResult,
} from '../domain/commitChecks/commitCheck';

export class CommitCheckRegistry {
  private readonly providers = new Map<string, CommitCheckProvider>();

  register(provider: CommitCheckProvider): () => void {
    if (!provider.id) throw new Error('Commit check provider needs an id.');
    if (this.providers.has(provider.id)) {
      throw new Error(`A commit check provider with id '${provider.id}' is already registered.`);
    }
    this.providers.set(provider.id, provider);
    return () => {
      this.providers.delete(provider.id);
    };
  }

  all(): CommitCheckProvider[] {
    return [...this.providers.values()];
  }
}

/**
 * Runs providers in registration order. A provider that throws becomes a
 * failure result instead of breaking the commit flow silently.
 */
export async function runCommitChecks(
  providers: readonly CommitCheckProvider[],
  context: CommitCheckContext,
): Promise<CommitCheckResult[]> {
  const results: CommitCheckResult[] = [];
  for (const provider of providers) {
    if (provider.isEnabled && !provider.isEnabled()) continue;
    try {
      results.push(...(await provider.run(context)));
    } catch (error) {
      results.push({
        providerId: provider.id,
        providerLabel: provider.label,
        severity: 'failure',
        title: `Check '${provider.label}' failed to run`,
        details: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

/** Built-in check: the index must be a valid, non-conflicted commit source. */
export class IndexCommitCheck implements CommitCheckProvider {
  readonly id = 'ideagit.index';
  readonly label = 'Staged index';

  run(context: CommitCheckContext): CommitCheckResult[] {
    const results: CommitCheckResult[] = [];
    if (context.message.trim().length === 0) {
      results.push(this.result('failure', 'Commit message is empty'));
    }
    if (!context.amend && context.groups.staged.length === 0) {
      results.push(this.result('failure', 'Nothing is staged'));
    }
    if (context.groups.conflicted.length > 0) {
      results.push(
        this.result('failure', `${context.groups.conflicted.length} unresolved conflict(s)`, 'Resolve and stage conflicts first.'),
      );
    }
    if (results.length === 0) {
      results.push(
        this.result(
          'success',
          context.amend
            ? 'Amend ready (message update)'
            : `${context.groups.staged.length} staged file(s) ready to commit`,
        ),
      );
    }
    return results;
  }

  private result(
    severity: CommitCheckResult['severity'],
    title: string,
    details?: string,
  ): CommitCheckResult {
    const result: CommitCheckResult = {
      providerId: this.id,
      providerLabel: this.label,
      severity,
      title,
    };
    if (details) result.details = details;
    return result;
  }
}

export class CommitChecksService {
  constructor(private readonly registry: CommitCheckRegistry) {}

  run(context: CommitCheckContext): Promise<CommitCheckResult[]> {
    return runCommitChecks(this.registry.all(), context);
  }
}
