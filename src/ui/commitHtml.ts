import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { CommitStrings } from '../protocol/messages';

/** UI strings for the Commit webview, translated in the extension host. */
export function commitStrings(): CommitStrings {
  const t = (message: string): string => vscode.l10n.t(message);
  return {
    allChangelists: t('All changelists'),
    groupConflicts: t('Merge Conflicts'),
    groupStaged: t('Staged Changes'),
    groupUnstaged: t('Unstaged Changes'),
    groupUntracked: t('Untracked Files'),
    nothingStaged: t('Nothing staged'),
    stagedCount: t('{0} staged'),
    noChanges: t('No changes in the working tree.'),
    binaryDiffUnavailable: t('Binary file: text preview is not available.'),
    noTextualChanges: t('No textual changes for this file.'),
    diffTruncated: t('… diff truncated …'),
    commit: t('Commit'),
    amend: t('Amend'),
    stage: t('Stage'),
    unstage: t('Unstage'),
    discard: t('Discard'),
    delete: t('Delete'),
    merge: t('Merge'),
    take: t('Take…'),
    resolve: t('Resolve'),
    stageHunk: t('Stage hunk'),
    unstageHunk: t('Unstage hunk'),
    stageLines: t('Stage {0} line(s)'),
    unstageLines: t('Unstage {0} line(s)'),
    working: t('Working…'),
    commitCreated: t('Commit created.'),
    commitFailed: t('Commit failed.'),
    invalidAuthor: t('Author must use the "Name <email>" format.'),
    selectChange: t('Select {0} change {1}'),
    selectLine: t('Select line {0} for staging'),
    selectLineTitle: t('Click to select this line for staging'),
    stageFileTitle: t('Stage this file (worktree → index)'),
    unstageFileTitle: t('Unstage this file (index → HEAD)'),
    discardFileTitle: t('Discard all changes in this file'),
    deleteUntrackedTitle: t('Delete this untracked file'),
    discardWorktreeTitle: t('Discard working tree changes'),
    mergeEditorTitle: t('Open the VS Code merge editor'),
    takeSideTitle: t('Take one side of the conflict'),
    resolveFileTitle: t('Stage the resolved file'),
    historyTitle: t('Recent commit messages'),
  };
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderCommitHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const t = (message: string): string => vscode.l10n.t(message);
  const attr = (message: string): string => escapeAttribute(t(message));
  const nonce = randomBytes(16).toString('base64');
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'commit.css'));
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'commit.js'));
  const iconBaseUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'icons'));
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${styleUri}">
  <title>${t('Commit')}</title>
</head>
<body data-icon-base="${iconBaseUri}">
  <div class="app" id="app">
    <header class="toolbar">
      <select id="repo-select" aria-label="${attr('Repository')}"></select>
      <select id="changelist-select" aria-label="${attr('Changelist filter')}"><option value="">${t('All changelists')}</option></select>
      <span id="head-label" class="branch-chip"></span>
      <span id="operation-label" class="operation-chip" hidden></span>
      <span class="spacer"></span>
      <button id="refresh" class="icon-button" data-icon-name="refresh" title="${attr('Refresh')}" aria-label="${attr('Refresh')}"></button>
    </header>
    <main class="body">
      <section class="changes-pane">
        <div id="changes" class="changes"></div>
      </section>
      <div id="splitter-horizontal" class="splitter splitter-horizontal" role="separator" aria-orientation="horizontal" aria-label="${attr('Resize changes pane')}" tabindex="0"></div>
      <section class="diff-pane">
        <div class="pane-title">
          <span class="pane-title-label" data-icon-name="diff"><span id="diff-title">${t('Diff')}</span></span>
          <button id="open-diff" class="secondary" type="button" disabled>${t('Open Diff')}</button>
        </div>
        <div id="diff-preview" class="diff-preview"></div>
      </section>
    </main>
    <div class="commit-box">
      <div class="commit-message-row">
        <textarea id="commit-message" placeholder="${attr('Commit message')}" rows="3" aria-label="${attr('Commit message')}"></textarea>
        <button id="commit-history" class="icon-button" data-icon-name="history" title="${attr('Recent commit messages')}" aria-label="${attr('Recent commit messages')}"></button>
      </div>
      <input id="author-override" type="text" placeholder="${attr('Author override (Name <email>)')}" aria-label="${attr('Author override')}">
      <div class="commit-actions">
        <label class="amend-label"><input id="amend-checkbox" type="checkbox"> ${t('Amend')}</label>
        <label class="amend-label"><input id="signoff-checkbox" type="checkbox"> ${t('Sign-off')}</label>
        <label class="amend-label"><input id="sign-checkbox" type="checkbox"> ${t('Sign')}</label>
        <span id="staged-count" class="staged-count">${t('Nothing staged')}</span>
        <button id="commit-button" type="button" disabled><span id="commit-button-label">${t('Commit')}</span></button>
        <button id="commit-push-button" type="button" class="secondary" disabled>${t('Commit and Push')}</button>
      </div>
    </div>
    <footer id="status" class="status" aria-live="polite"></footer>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
