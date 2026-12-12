export interface ParsedRef {
  /** Full ref name, e.g. refs/heads/main. */
  name: string;
  /** Short display name, e.g. main. */
  shortName: string;
  objectId: string;
  upstream?: string;
  /** True when this ref is the current HEAD branch. */
  isHead: boolean;
}

/**
 * `for-each-ref` is line oriented and ref names cannot contain newlines, so
 * lines are safe record boundaries. Fields inside a line are NUL separated.
 */
export const FOR_EACH_REF_FORMAT = '%(refname)%00%(objectname)%00%(upstream:short)%00%(HEAD)%00%(refname:short)';

export function parseForEachRef(input: string | Buffer): ParsedRef[] {
  const text = typeof input === 'string' ? input : input.toString('utf8');
  const refs: ParsedRef[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const fields = line.split('\0');
    if (fields.length < 5) continue;
    const [name, objectId, upstream, head, shortName] = fields as [string, string, string, string, string];
    if (!name || !objectId) continue;
    const ref: ParsedRef = {
      name,
      shortName: shortName || name,
      objectId,
      isHead: head === '*',
    };
    if (upstream) ref.upstream = upstream;
    refs.push(ref);
  }
  return refs;
}
