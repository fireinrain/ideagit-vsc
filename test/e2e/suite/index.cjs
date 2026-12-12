// Minimal in-host smoke test. Runs inside the VS Code Extension Host.
const assert = require('node:assert');

exports.run = async function run() {
  const vscode = require('vscode');

  const extension = vscode.extensions.getExtension('ideagit.ideagit-vscode');
  assert.ok(extension, 'IdeaGit extension should be discoverable');

  await extension.activate();
  assert.ok(extension.isActive, 'IdeaGit extension should activate');

  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes('ideagit.openLog'), 'ideagit.openLog command should be registered');
  assert.ok(commands.includes('ideagit.openCommit'), 'ideagit.openCommit command should be registered');
  assert.ok(
    commands.includes('ideagit.showDiagnostics'),
    'ideagit.showDiagnostics command should be registered',
  );
  assert.ok(
    commands.includes('ideagit.refreshRepository'),
    'ideagit.refreshRepository command should be registered',
  );

  // Opening the views exercises the webview controllers, HTML generation and
  // registry wiring. A thrown error rejects the command.
  await vscode.commands.executeCommand('ideagit.openLog');
  await new Promise((resolve) => setTimeout(resolve, 2000));
  await vscode.commands.executeCommand('ideagit.openCommit');
  await new Promise((resolve) => setTimeout(resolve, 2000));

  await vscode.commands.executeCommand('ideagit.refreshRepository');
  await new Promise((resolve) => setTimeout(resolve, 500));
  await vscode.commands.executeCommand('ideagit.showDiagnostics');
  await new Promise((resolve) => setTimeout(resolve, 500));

  console.log('[e2e] IdeaGit activated and Log webview opened');
};
