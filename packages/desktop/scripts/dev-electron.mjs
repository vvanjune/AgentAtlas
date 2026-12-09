import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const desktopRoot = path.resolve(import.meta.dirname, '..');
const electronBin = require('electron');
const pnpmOptions = { stdio: 'inherit', shell: process.platform === 'win32' };

function runSyncStep(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, ...pnpmOptions });
    child.once('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

async function main() {
  console.log('[AgentAtlas] Building core, adapters & electron main...');
  await runSyncStep('pnpm', ['--filter', '@agent-atlas/core', 'build'], path.resolve(desktopRoot, '../..'));
  await runSyncStep('pnpm', ['--filter', '@agent-atlas/adapters', 'build'], path.resolve(desktopRoot, '../..'));
  await runSyncStep('pnpm', ['run', 'build:electron'], desktopRoot);

  console.log('[AgentAtlas] Starting Vite renderer dev server...');
  const viteProc = spawn('pnpm', ['exec', 'vite', '--port', '5179', '--strictPort'], {
    cwd: desktopRoot,
    ...pnpmOptions,
  });

  // Wait until Vite responds
  const url = 'http://127.0.0.1:5179';
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) break;
    } catch {
      // wait
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  console.log('[AgentAtlas] Launching desktop window...');
  const mainEntry = path.join(desktopRoot, 'dist', 'electron', 'main.mjs');
  if (!fs.existsSync(mainEntry)) {
    throw new Error(`Missing electron entry: ${mainEntry}`);
  }

  const electronProc = spawn(electronBin, [mainEntry], {
    cwd: desktopRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      ATLAS_DEV_URL: url,
    },
  });

  const cleanup = () => {
    viteProc.kill();
    electronProc.kill();
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  electronProc.on('exit', (code) => {
    viteProc.kill();
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
