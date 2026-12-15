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

export interface HunkHeader {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

export function parseHunkHeader(header: string): HunkHeader | undefined {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
  if (!match) return undefined;
  return {
    oldStart: Number(match[1]),
    oldCount: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newCount: match[4] === undefined ? 1 : Number(match[4]),
  };
}

/**
 * Rebuilds a hunk containing only the selected body lines (indices into
 * `hunk.lines`). Unselected deletions become context lines and unselected
 * additions are dropped, which is what `git add -e` does. Counts are
 * recomputed; starts are kept because the patch is applied as a single hunk
 * against the same pre-image.
 */
export function rebuildHunkWithLines(
  hunk: DiffHunk,
  selected: ReadonlySet<number>,
): { header: string; lines: string[] } | undefined {
  const parsed = parseHunkHeader(hunk.header);
  if (!parsed) return undefined;

  const lines: string[] = [];
  let oldCount = 0;
  let newCount = 0;
  for (let index = 0; index < hunk.lines.length; index++) {
    const line = hunk.lines[index] as string;
    const prefix = line.charAt(0);
    if (prefix === '\\') {
      lines.push(line);
      continue;
    }
    if (prefix === ' ') {
      lines.push(line);
      oldCount++;
      newCount++;
      continue;
    }
    if (prefix === '-') {
      if (selected.has(index)) {
        lines.push(line);
        oldCount++;
      } else {
        lines.push(` ${line.slice(1)}`);
        oldCount++;
        newCount++;
      }
      continue;
    }
    if (prefix === '+') {
      if (selected.has(index)) {
        lines.push(line);
        newCount++;
      }
    }
  }

  // Nothing actually changed (all selected lines were context or kept deletions).
  if (oldCount === newCount) return undefined;
  return { header: `@@ -${parsed.oldStart},${oldCount} +${parsed.newStart},${newCount} @@`, lines };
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
