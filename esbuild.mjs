import esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const shared = {
  bundle: true,
  sourcemap: true,
  logLevel: 'info',
  target: ['es2022'],
};

const extensionCtx = await esbuild.context({
  ...shared,
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.js',
  platform: 'node',
  format: 'cjs',
  external: ['vscode'],
});

const webviewCtx = await esbuild.context({
  ...shared,
  entryPoints: ['src/webview/log/main.ts'],
  outfile: 'media/log.js',
  platform: 'browser',
  format: 'iife',
});

const commitWebviewCtx = await esbuild.context({
  ...shared,
  entryPoints: ['src/webview/commit/main.ts'],
  outfile: 'media/commit.js',
  platform: 'browser',
  format: 'iife',
});

if (watch) {
  await Promise.all([extensionCtx.watch(), webviewCtx.watch(), commitWebviewCtx.watch()]);
  console.log('[esbuild] watching extension and webview bundles');
} else {
  await Promise.all([extensionCtx.rebuild(), webviewCtx.rebuild(), commitWebviewCtx.rebuild()]);
  await Promise.all([extensionCtx.dispose(), webviewCtx.dispose(), commitWebviewCtx.dispose()]);
}
