import * as vscode from 'vscode';
import * as path from 'node:path';
import type { RepositoryRegistry } from '../application/repositoryRegistry';
import { isPathInside } from '../common/pathSafety';
import type { RepositoryId } from '../domain/repository/repositoryId';
import type { RevisionSource } from '../git/gitRepository';

export const GIT_BLOB_SCHEME = 'ideagit-git';

const REVISION_TOKENS = new Set<string>(['HEAD', 'INDEX', 'BASE', 'OURS', 'THEIRS']);

interface BlobUriParams {
  repoId: string;
  ref: string;
}

/**
 * Serves file contents at a Git revision to the native diff editor.
 * The URI carries a repository id and a revision; both are validated here.
 * The webview never constructs these URIs.
 */
export class GitBlobContentProvider implements vscode.TextDocumentContentProvider {
  constructor(private readonly registry: RepositoryRegistry) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const params = parseParams(uri);
    const entry = this.registry.get(params.repoId as RepositoryId);
    if (!entry) throw new Error('Unknown repository');
    if (!/^[0-9a-f]{4,64}$/i.test(params.ref) && !REVISION_TOKENS.has(params.ref)) {
      throw new Error('Invalid revision');
    }

    const fileUri = uri.with({ scheme: 'file', query: '' });
    if (!isPathInside(entry.identity.rootPath, fileUri.fsPath)) {
      throw new Error('File is outside the repository');
    }
    const relative = path
      .relative(entry.identity.rootPath, fileUri.fsPath)
      .split(path.sep)
      .join('/');
    const content = REVISION_TOKENS.has(params.ref)
      ? await entry.git.showRevisionFile(params.ref as RevisionSource, relative)
      : await entry.git.showFile(params.ref, relative);
    return content.toString('utf8');
  }
}

export function gitBlobUri(rootUri: vscode.Uri, repoId: string, ref: string, relativePath: string): vscode.Uri {
  const fileUri = vscode.Uri.joinPath(rootUri, relativePath);
  const params: BlobUriParams = { repoId, ref };
  return fileUri.with({ scheme: GIT_BLOB_SCHEME, query: encodeURIComponent(JSON.stringify(params)) });
}

function parseParams(uri: vscode.Uri): BlobUriParams {
  const raw = JSON.parse(decodeURIComponent(uri.query)) as Partial<BlobUriParams>;
  if (typeof raw.repoId !== 'string' || typeof raw.ref !== 'string') {
    throw new Error('Invalid Git blob URI');
  }
  return { repoId: raw.repoId, ref: raw.ref };
}
