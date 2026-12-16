export type HostingProvider = 'github' | 'gitlab' | 'bitbucket' | 'generic';

export interface HostingInfo {
  provider: HostingProvider;
  host: string;
  owner: string;
  repository: string;
  /** Web base URL without credentials. */
  baseUrl: string;
}

/**
 * Parses HTTPS, SSH and scp-like Git remote URLs into a web hosting location.
 * Credentials (user:token@) are always discarded - they never reach a URL we
 * open or display.
 */
export function parseRemoteUrl(remote: string): HostingInfo | undefined {
  const trimmed = remote.trim();
  if (!trimmed) return undefined;

  let host: string | undefined;
  let path: string | undefined;

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      host = url.hostname;
      path = url.pathname;
    } catch {
      return undefined;
    }
  } else {
    // scp-like: [user@]host:path
    const match = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(trimmed);
    if (!match) return undefined;
    host = match[1];
    path = match[2];
  }

  if (!host || !path || host.length <= 1 || host === 'localhost') return undefined;

  const cleaned = path
    .replace(/^\/+/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  const segments = cleaned.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 2) return undefined;

  const repository = segments[segments.length - 1] as string;
  const owner = segments.slice(0, -1).join('/');
  const provider: HostingProvider =
    host === 'github.com'
      ? 'github'
      : host === 'gitlab.com'
        ? 'gitlab'
        : host === 'bitbucket.org'
          ? 'bitbucket'
          : 'generic';

  return { provider, host, owner, repository, baseUrl: `https://${host}/${owner}/${repository}` };
}

/** Web URL for one commit, falling back to the repository page. */
export function remoteCommitUrl(info: HostingInfo, hash: string): string {
  if (!/^[0-9a-f]{4,64}$/i.test(hash)) return info.baseUrl;
  switch (info.provider) {
    case 'github':
      return `${info.baseUrl}/commit/${hash}`;
    case 'gitlab':
      return `${info.baseUrl}/-/commit/${hash}`;
    case 'bitbucket':
      return `${info.baseUrl}/commits/${hash}`;
    default:
      return info.baseUrl;
  }
}

/** Web URL for a file at a revision, falling back to the repository page. */
export function remoteFileUrl(info: HostingInfo, ref: string, filePath: string): string {
  if (!ref || !filePath) return info.baseUrl;
  const safeRef = /^[0-9a-zA-Z._/-]+$/.test(ref) ? ref : undefined;
  if (!safeRef) return info.baseUrl;
  const encodedPath = filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  switch (info.provider) {
    case 'github':
      return `${info.baseUrl}/blob/${safeRef}/${encodedPath}`;
    case 'gitlab':
      return `${info.baseUrl}/-/blob/${safeRef}/${encodedPath}`;
    case 'bitbucket':
      return `${info.baseUrl}/src/${safeRef}/${encodedPath}`;
    default:
      return info.baseUrl;
  }
}

/** Encodes a branch for a URL path while keeping its slashes readable. */
function encodeBranchPath(branch: string): string {
  return branch
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** Web URL for creating a pull/merge request from source into target. */
export function remotePullRequestUrl(info: HostingInfo, sourceBranch: string, targetBranch: string): string {
  if (!sourceBranch || !targetBranch) return info.baseUrl;
  switch (info.provider) {
    case 'github':
      return `${info.baseUrl}/compare/${encodeBranchPath(targetBranch)}...${encodeBranchPath(sourceBranch)}?expand=1`;
    case 'gitlab': {
      const source = encodeURIComponent(sourceBranch);
      const target = encodeURIComponent(targetBranch);
      return `${info.baseUrl}/-/merge_requests/new?merge_request[source_branch]=${source}&merge_request[target_branch]=${target}`;
    }
    case 'bitbucket': {
      const source = encodeURIComponent(sourceBranch);
      const target = encodeURIComponent(targetBranch);
      return `${info.baseUrl}/pull-requests/new?source=${source}&t=${target}`;
    }
    default:
      return info.baseUrl;
  }
}
