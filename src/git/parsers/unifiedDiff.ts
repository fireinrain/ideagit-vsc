export interface DiffHunk {
  /** Zero-based position within its file section. */
  index: number;
  header: string;
  lines: string[];
}

export interface FileDiff {
  headerLines: string[];
  hunks: DiffHunk[];
}

/**
 * Splits a unified diff into file sections and hunks. Used to rebuild a patch
 * containing only selected hunks before `git apply --cached`.
 */
export function splitUnifiedDiff(patch: string): FileDiff[] {
  const files: FileDiff[] = [];
  let current: FileDiff | undefined;
  let hunk: DiffHunk | undefined;
  let hunkIndex = 0;

  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = { headerLines: [line], hunks: [] };
      files.push(current);
      hunk = undefined;
      hunkIndex = 0;
      continue;
    }
    if (!current) continue;
    if (line.startsWith('@@')) {
      hunk = { index: hunkIndex++, header: line, lines: [] };
      current.hunks.push(hunk);
      continue;
    }
    if (hunk) hunk.lines.push(line);
    else current.headerLines.push(line);
  }
  return files;
}

/** Rebuilds a single-file patch with only the selected hunk indices. */
export function buildPatchWithHunks(file: FileDiff, indices: readonly number[]): string {
  const selected = new Set(indices);
  const parts = [...file.headerLines];
  for (const hunk of file.hunks) {
    if (!selected.has(hunk.index)) continue;
    parts.push(hunk.header, ...hunk.lines);
  }
  if (parts.length === file.headerLines.length) return '';
  return `${parts.join('\n').replace(/\n+$/, '')}\n`;
}
