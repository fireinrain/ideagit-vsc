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

export interface NamedFilePatch {
  path: string;
  patch: string;
}

/**
 * Splits a multi-file patch into independently applicable per-file patches.
 * The path is the post-image path (rename target, new file name), falling back
 * to the pre-image for deletions.
 */
export function splitPatchByFile(patch: string): NamedFilePatch[] {
  const result: NamedFilePatch[] = [];
  for (const file of splitUnifiedDiff(patch)) {
    const path = filePathOf(file);
    if (!path) continue;
    const text =
      file.hunks.length === 0
        ? `${file.headerLines.join('\n')}\n`
        : buildPatchWithHunks(
            file,
            file.hunks.map((hunk) => hunk.index),
          );
    if (text.trim()) result.push({ path, patch: text });
  }
  return result;
}

function filePathOf(file: FileDiff): string | undefined {
  const strip = (line: string | undefined): string | undefined => {
    if (!line) return undefined;
    let value = line.slice(4).trim();
    if (value === '/dev/null') return undefined;
    if (value.startsWith('a/') || value.startsWith('b/')) value = value.slice(2);
    return value || undefined;
  };
  const header = file.headerLines;
  const path = strip(header.find((line) => line.startsWith('+++ '))) ?? strip(header.find((line) => line.startsWith('--- ')));
  if (path) return path;
  const gitLine = header.find((line) => line.startsWith('diff --git '));
  const match = gitLine ? /^diff --git a\/(.+) b\/(.+)$/.exec(gitLine) : null;
  return match?.[2];
}
