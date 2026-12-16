import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { LogStrings } from '../protocol/messages';

/** UI strings for the Log webview, translated in the extension host. */
export function logStrings(): LogStrings {
  const t = (message: string): string => vscode.l10n.t(message);
  return {
    allBranches: t('All branches'),
    groupLocal: t('Local'),
    groupRemote: t('Remote'),
    groupTags: t('Tags'),
    noCommits: t('No commits match the current filter.'),
    menuCopyHash: t('Copy Commit Hash'),
    menuCheckout: t('Checkout Revision'),
    menuNewBranch: t('New Branch from Commit…'),
    menuCreateTag: t('Create Tag…'),
    menuInteractiveRebase: t('Interactive Rebase from Here…'),
    menuResetHere: t('Reset Current Branch Here…'),
    menuCompareWithLocal: t('Compare with Local'),
    menuOpenOnRemote: t('Open Commit on Remote'),
    parentDiffAgainst: t('Diff against:'),
    parent: t('parent'),
    binaryDiffUnavailable: t('Binary file: text preview is not available.'),
    noTextualChanges: t('No textual changes for this file.'),
    diffTruncated: t('… diff truncated …'),
    menuOpenFile: t('Open File'),
    menuOpenAtRevision: t('Open File at Revision'),
    menuFileHistory: t('Show File History'),
    menuCopyPath: t('Copy Path'),
    menuOpenRemote: t('Open File on Remote'),
  };
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderLogHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const t = (message: string): string => vscode.l10n.t(message);
  const attr = (message: string): string => escapeAttribute(t(message));
  const nonce = randomBytes(16).toString('base64');
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'log.css'));
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'log.js'));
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
  <title>${t('Git Log')}</title>
</head>
<body data-icon-base="${iconBaseUri}">
  <div class="app" id="app">
    <header class="toolbar">
      <select id="repo-select" aria-label="${attr('Repository')}"></select>
      <span id="head-label" class="branch-chip"></span>
      <span id="operation-label" class="operation-chip" hidden></span>
      <span class="spacer"></span>
      <button id="refresh" class="icon-button" data-icon-name="refresh" title="${attr('Refresh')}" aria-label="${attr('Refresh')}"></button>
    </header>
    <div class="filters">
      <input id="filter-text" type="search" placeholder="${attr('Search commits by message…')}" aria-label="${attr('Search commits by message')}">
      <input id="filter-author" type="search" placeholder="${attr('Author…')}" aria-label="${attr('Filter commits by author')}">
      <select id="filter-branch" aria-label="${attr('Branch filter')}"><option value="">${t('All branches')}</option></select>
      <button id="filter-clear" class="secondary" type="button">${t('Clear')}</button>
    </div>
    <div class="filters filters-secondary">
      <input id="filter-path" type="search" placeholder="${attr('Path…')}" aria-label="${attr('Filter by path')}">
      <input id="filter-range" type="search" placeholder="${attr('Range (from..to)…')}" aria-label="${attr('Commit range')}">
      <input id="filter-since" type="date" aria-label="${attr('Since date')}">
      <input id="filter-until" type="date" aria-label="${attr('Until date')}">
      <select id="filter-order" aria-label="${attr('Commit order')}"><option value="date">${t('Date order')}</option><option value="topo">${t('Topological')}</option></select>
      <label class="check"><input id="filter-regex" type="checkbox"> ${t('Regex')}</label>
      <label class="check"><input id="filter-hide-merges" type="checkbox"> ${t('Hide merges')}</label>
      <label class="check"><input id="filter-first-parent" type="checkbox"> ${t('First parent')}</label>
    </div>
    <div id="filter-chips" class="filter-chips" aria-label="${attr('Active filters')}"></div>
    <main class="body">
      <aside class="branches-pane" aria-label="${attr('Branches')}">
        <div class="pane-title"><span data-icon-name="branch">${t('Branches')}</span></div>
        <div id="branches" class="branches"></div>
      </aside>
      <section class="commits-pane" aria-label="${attr('Commits')}">
        <div class="commit-header" aria-hidden="true">
          <span class="col-graph"></span>
          <span class="col-subject">${t('Subject')}</span>
          <span class="col-author">${t('Author')}</span>
          <span class="col-date">${t('Date')}</span>
        </div>
        <div id="commit-list" class="commit-list" role="listbox" aria-label="${attr('Commit list')}"></div>
        <div id="list-footer" class="list-footer" hidden>${t('Loading more…')}</div>
      </section>
      <div id="splitter-vertical" class="splitter splitter-vertical" role="separator" aria-orientation="vertical" aria-label="${attr('Resize details pane')}" tabindex="0"></div>
      <section class="right-pane">
        <div class="files-pane">
          <div class="pane-title"><span data-icon-name="changes">${t('Changed Files')}</span></div>
          <ul id="files" class="files"></ul>
        </div>
        <div class="details-pane">
          <div class="pane-title"><span data-icon-name="commit">${t('Commit Details')}</span></div>
          <div id="details-message" class="commit-message">${t('Select a commit')}</div>
          <div id="details-meta" class="commit-meta"></div>
          <div id="parent-switch" class="parent-switch" hidden></div>
        </div>
      </section>
    </main>
    <div id="splitter-horizontal" class="splitter splitter-horizontal" role="separator" aria-orientation="horizontal" aria-label="${attr('Resize diff pane')}" tabindex="0"></div>
    <section class="diff-pane" aria-label="${attr('Diff preview')}">
      <div class="pane-title">
        <span class="pane-title-label" data-icon-name="diff"><span id="diff-title">${t('Diff')}</span></span>
        <button id="open-diff" class="secondary" type="button" disabled>${t('Open Diff')}</button>
      </div>
      <pre id="diff-preview" class="diff-preview"></pre>
    </section>
    <footer id="status" class="status" aria-live="polite"></footer>
    <div id="commit-menu" class="context-menu" role="menu" hidden></div>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
