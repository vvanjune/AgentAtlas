// Guard against accidentally dropping an IPC endpoint from the preload or main build.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const source = name => fs.readFileSync(new URL('../electron/' + name, import.meta.url), 'utf8');
const channels = (text, re) => new Set(Array.from(text.matchAll(re), m => m[1]));
const invokes = channels(source('preload.cts'), /ipcRenderer\.invoke\(\s*'([^']+)'/g);
const handlers = channels(source('main.ts'), /ipcMain\.handle\(\s*'([^']+)'/g);
assert.ok(invokes.size > 20);
assert.deepEqual(invokes, handlers);
console.log('IPC contract checked:', invokes.size, 'channels. Run test:electron for UI coverage.');
