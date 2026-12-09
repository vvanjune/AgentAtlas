import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const vitePath = require.resolve('vite');
const viteRequire = createRequire(vitePath);
const esbuild = viteRequire('esbuild');

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'dist', 'electron');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. Bundle Electron main process + workspace packages into a single self-contained ESM file
await esbuild.build({
  entryPoints: [path.join(root, 'electron', 'main.ts')],
  outfile: path.join(outDir, 'main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  external: ['electron', 'fsevents', 'node:*'],
  banner: {
    js: `import { createRequire as __atlasCreateRequire } from 'node:module'; const require = __atlasCreateRequire(import.meta.url);`,
  },
});

// 2. Bundle preload script as strict CommonJS (.cjs) for sandboxed BrowserWindow
await esbuild.build({
  entryPoints: [path.join(root, 'electron', 'preload.cts')],
  outfile: path.join(outDir, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
});

console.log('[build-electron] Built self-contained dist/electron/main.mjs & preload.cjs');
