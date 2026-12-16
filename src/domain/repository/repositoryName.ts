/**
 * Derives a folder name from a clone URL or local path:
 * "https://host/owner/repo.git" -> "repo", "git@host:team/repo.git" -> "repo".
 */
export function repositoryNameFromUrl(remote: string): string {
  const cleaned = remote
    .trim()
    .replace(/[\\/]+$/, '')
    .replace(/\.git$/i, '')
    .replace(/[\\/]+$/, '');
  const segments = cleaned.split(/[\\/:]/).filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? '';
}
