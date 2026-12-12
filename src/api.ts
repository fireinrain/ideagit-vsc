import type * as vscode from 'vscode';
import type { CommitCheckProvider } from './domain/commitChecks/commitCheck';

/** API returned by the extension's activate() for other extensions. */
export interface IdeaGitApi {
  registerCommitCheckProvider(provider: CommitCheckProvider): vscode.Disposable;
}
