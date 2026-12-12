// Runs the extension inside a real VS Code Extension Host using the locally
// installed VS Code (no re-download). Creates a temporary Git workspace first.
import { runTests } from '@vscode/test-electron';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionDevelopmentPath = path.resolve(here, '../..');
const extensionTestsPath = path.resolve(here, 'suite/index.cjs');

const workspace = mkdtempSync(path.join(tmpdir(), 'ideagit-e2e-workspace-'));
const git = (...args) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' });
git('init', '-b', 'main');
git('config', 'user.name', 'E2E User');
git('config', 'user.email', 'e2e@example.com');
writeFileSync(path.join(workspace, 'hello.txt'), 'hello\n');
git('add', '-A');
git('commit', '-m', 'initial commit');

const vscodeExecutablePath =
  process.env.VSCODE_EXECUTABLE_PATH || '/Applications/Visual Studio Code.app/Contents/MacOS/Code';

try {
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath,
    extensionTestsPath,
    launchArgs: [workspace, '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust'],
  });
  console.log('[e2e] passed');
} catch (error) {
  console.error('[e2e] failed:', error);
  process.exit(1);
}
