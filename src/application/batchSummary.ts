export type BatchStatus = 'ok' | 'failed' | 'skipped';

export interface BatchResult {
  repoId: string;
  /** Display label (usually the repository folder name). */
  label?: string;
  status: BatchStatus;
  error?: string;
}

export interface BatchSummary {
  succeeded: number;
  failed: number;
  skipped: number;
  message: string;
  failures: string[];
}

const MAX_ERROR_LENGTH = 120;

export function summarizeBatch(results: readonly BatchResult[]): BatchSummary {
  const succeeded = results.filter((result) => result.status === 'ok').length;
  const failed = results.filter((result) => result.status === 'failed').length;
  const skipped = results.filter((result) => result.status === 'skipped').length;

  const parts = [`${succeeded} succeeded`];
  if (failed > 0) parts.push(`${failed} failed`);
  if (skipped > 0) parts.push(`${skipped} skipped`);

  const failures = results
    .filter((result) => result.status === 'failed')
    .map((result) => {
      const label = result.label ?? result.repoId;
      const error = (result.error ?? 'failed').replace(/\s+/g, ' ').trim();
      const short = error.length > MAX_ERROR_LENGTH ? `${error.slice(0, MAX_ERROR_LENGTH - 1)}…` : error;
      return `${label}: ${short}`;
    });

  return { succeeded, failed, skipped, message: parts.join(', '), failures };
}
