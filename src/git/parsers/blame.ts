export interface BlameLine {
  lineNumber: number;
  content: string;
  commit: string;
  author: string;
  authorEmail?: string;
  /** Unix milliseconds. */
  authorTime: number;
  summary?: string;
}

interface CommitInfo {
  author: string;
  email?: string;
  time: number;
  summary?: string;
}

const HEADER = /^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/;

/**
 * Parses `git blame --porcelain`.
 *
 * Porcelain repeats a header line per blamed line but emits commit metadata
 * only once per commit, so metadata is cached by commit hash and the code line
 * (leading TAB) is the only thing that produces output.
 */
export function parseBlame(input: string | Buffer): BlameLine[] {
  const text = typeof input === 'string' ? input : input.toString('utf8');
  const commits = new Map<string, CommitInfo>();
  const lines: BlameLine[] = [];
  let currentSha: string | undefined;
  let currentLine = 0;

  for (const line of text.split('\n')) {
    if (line.startsWith('\t')) {
      if (!currentSha) continue;
      const info = commits.get(currentSha);
      const blame: BlameLine = {
        lineNumber: currentLine,
        content: line.slice(1),
        commit: currentSha,
        author: info?.author ?? '',
        authorTime: info?.time ?? 0,
      };
      if (info?.email) blame.authorEmail = info.email;
      if (info?.summary) blame.summary = info.summary;
      lines.push(blame);
      continue;
    }

    const header = HEADER.exec(line);
    if (header) {
      currentSha = header[1] as string;
      currentLine = Number(header[2]);
      if (!commits.has(currentSha)) commits.set(currentSha, { author: '', time: 0 });
      continue;
    }

    if (!currentSha) continue;
    const info = commits.get(currentSha);
    if (!info) continue;
    if (line.startsWith('author ')) info.author = line.slice('author '.length);
    else if (line.startsWith('author-mail ')) {
      info.email = line.slice('author-mail '.length).replace(/^</, '').replace(/>$/, '');
    } else if (line.startsWith('author-time ')) info.time = Number(line.slice('author-time '.length)) * 1000;
    else if (line.startsWith('summary ')) info.summary = line.slice('summary '.length);
  }
  return lines;
}
