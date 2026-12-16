import { describe, expect, it } from 'vitest';
import {
  parseRemoteUrl,
  remoteCommitUrl,
  remoteFileUrl,
  remotePullRequestUrl,
} from '../../src/domain/hosting/hostingUrl';

describe('parseRemoteUrl', () => {
  it('parses HTTPS remotes and strips credentials', () => {
    expect(parseRemoteUrl('https://github.com/owner/repo.git')).toMatchObject({
      provider: 'github',
      host: 'github.com',
      owner: 'owner',
      repository: 'repo',
      baseUrl: 'https://github.com/owner/repo',
    });
    const withToken = parseRemoteUrl('https://user:secret-token@github.com/owner/repo.git');
    expect(withToken?.baseUrl).toBe('https://github.com/owner/repo');
    expect(JSON.stringify(withToken)).not.toContain('secret-token');
  });

  it('parses scp-like and ssh remotes', () => {
    expect(parseRemoteUrl('git@github.com:owner/repo.git')?.baseUrl).toBe('https://github.com/owner/repo');
    expect(parseRemoteUrl('ssh://git@gitlab.com/group/sub/repo.git')).toMatchObject({
      provider: 'gitlab',
      owner: 'group/sub',
      repository: 'repo',
    });
    expect(parseRemoteUrl('git@bitbucket.org:team/repo.git')?.provider).toBe('bitbucket');
  });

  it('keeps unknown hosts as generic', () => {
    expect(parseRemoteUrl('https://git.example.com/team/repo.git')).toMatchObject({
      provider: 'generic',
      host: 'git.example.com',
    });
  });

  it('rejects local paths and malformed remotes', () => {
    expect(parseRemoteUrl('/Users/me/repo')).toBeUndefined();
    expect(parseRemoteUrl('file:///Users/me/repo')).toBeUndefined();
    expect(parseRemoteUrl('C:\\repos\\repo')).toBeUndefined();
    expect(parseRemoteUrl('git@github.com:repo.git')).toBeUndefined();
    expect(parseRemoteUrl('')).toBeUndefined();
  });
});

describe('remoteCommitUrl', () => {
  const base = {
    host: 'github.com',
    owner: 'owner',
    repository: 'repo',
    baseUrl: 'https://github.com/owner/repo',
  };

  it('builds provider-specific commit URLs', () => {
    expect(remoteCommitUrl({ ...base, provider: 'github' }, 'abcdef12')).toBe(
      'https://github.com/owner/repo/commit/abcdef12',
    );
    expect(remoteCommitUrl({ ...base, provider: 'gitlab' }, 'abcdef12')).toBe(
      'https://github.com/owner/repo/-/commit/abcdef12',
    );
    expect(remoteCommitUrl({ ...base, provider: 'bitbucket' }, 'abcdef12')).toBe(
      'https://github.com/owner/repo/commits/abcdef12',
    );
    expect(remoteCommitUrl({ ...base, provider: 'generic' }, 'abcdef12')).toBe(base.baseUrl);
  });

  it('falls back to the repository page for invalid hashes', () => {
    expect(remoteCommitUrl({ ...base, provider: 'github' }, '--upload-pack=evil')).toBe(base.baseUrl);
  });
});

describe('remotePullRequestUrl', () => {
  const base = {
    host: 'github.com',
    owner: 'owner',
    repository: 'repo',
    baseUrl: 'https://github.com/owner/repo',
  };

  it('builds provider-specific pull/merge request URLs', () => {
    expect(remotePullRequestUrl({ ...base, provider: 'github' }, 'feature/x', 'main')).toBe(
      'https://github.com/owner/repo/compare/main...feature/x?expand=1',
    );
    expect(remotePullRequestUrl({ ...base, provider: 'gitlab' }, 'feature/x', 'main')).toBe(
      'https://github.com/owner/repo/-/merge_requests/new?merge_request[source_branch]=feature%2Fx&merge_request[target_branch]=main',
    );
    expect(remotePullRequestUrl({ ...base, provider: 'bitbucket' }, 'feature/x', 'main')).toBe(
      'https://github.com/owner/repo/pull-requests/new?source=feature%2Fx&t=main',
    );
    expect(remotePullRequestUrl({ ...base, provider: 'generic' }, 'feature/x', 'main')).toBe(base.baseUrl);
  });

  it('falls back to the repository page when a branch is missing', () => {
    expect(remotePullRequestUrl({ ...base, provider: 'github' }, '', 'main')).toBe(base.baseUrl);
    expect(remotePullRequestUrl({ ...base, provider: 'github' }, 'feature', '')).toBe(base.baseUrl);
  });
});

describe('remoteFileUrl', () => {
  const base = {
    host: 'github.com',
    owner: 'owner',
    repository: 'repo',
    baseUrl: 'https://github.com/owner/repo',
  };

  it('builds provider-specific file URLs', () => {
    expect(remoteFileUrl({ ...base, provider: 'github' }, 'abcdef12', 'src/a b.ts')).toBe(
      'https://github.com/owner/repo/blob/abcdef12/src/a%20b.ts',
    );
    expect(remoteFileUrl({ ...base, provider: 'gitlab' }, 'main', 'src/a.ts')).toBe(
      'https://github.com/owner/repo/-/blob/main/src/a.ts',
    );
    expect(remoteFileUrl({ ...base, provider: 'bitbucket' }, 'main', 'src/a.ts')).toBe(
      'https://github.com/owner/repo/src/main/src/a.ts',
    );
  });

  it('rejects unsafe refs and empty paths', () => {
    expect(remoteFileUrl({ ...base, provider: 'github' }, '--upload-pack=evil', 'a.ts')).toBe(base.baseUrl);
    expect(remoteFileUrl({ ...base, provider: 'github' }, 'main', '')).toBe(base.baseUrl);
  });
});
