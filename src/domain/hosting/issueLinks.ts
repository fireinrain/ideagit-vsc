export interface MessagePart {
  text: string;
  /** Absolute http(s) link, only set for matched issue keys. */
  url?: string;
}

/**
 * Splits a commit message into text and issue links.
 *
 * `pattern` is a regular expression; `urlTemplate` may reference capture
 * groups with `$1`, `$2`, ... (`$0` is the whole match). Only http(s) links are
 * produced, and an invalid pattern simply yields plain text.
 */
export function linkifyIssues(message: string, pattern: string, urlTemplate: string): MessagePart[] {
  const plain: MessagePart[] = [{ text: message }];
  if (!message || !pattern || !urlTemplate) return plain;

  let regex: RegExp;
  try {
    regex = new RegExp(pattern, 'g');
  } catch {
    return plain;
  }

  const parts: MessagePart[] = [];
  let last = 0;
  for (const match of message.matchAll(regex)) {
    const matched = match[0];
    const index = match.index ?? 0;
    if (!matched) continue;
    const url = urlTemplate.replace(/\$(\d+)/g, (_token, group: string) => {
      const value = group === '0' ? matched : match[Number(group)];
      return value ?? '';
    });
    if (!/^https?:\/\//i.test(url)) continue;
    if (index > last) parts.push({ text: message.slice(last, index) });
    parts.push({ text: matched, url });
    last = index + matched.length;
  }

  if (parts.length === 0) return plain;
  if (last < message.length) parts.push({ text: message.slice(last) });
  return parts;
}
