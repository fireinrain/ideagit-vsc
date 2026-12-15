import * as vscode from 'vscode';

/**
 * Shorthand for vscode.l10n.t: the English message is the translation key,
 * `{0}`, `{1}`, ... are placeholders.
 */
export function t(message: string, ...args: (string | number | boolean)[]): string {
  return vscode.l10n.t(message, ...args);
}
