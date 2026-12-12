import * as vscode from 'vscode';

export const EMPTY_SCHEME = 'ideagit-empty';

/**
 * Serves an empty document. Used as the left-hand side when diffing a root
 * commit, which has no parent.
 */
export class EmptyContentProvider implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(): string {
    return '';
  }
}

export function emptyDocumentUri(): vscode.Uri {
  return vscode.Uri.parse(`${EMPTY_SCHEME}:/empty`);
}
