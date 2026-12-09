import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const binExt = process.platform === 'win32' ? '.cmd' : '';

function runLocalBin(name, args) {
  return new Promise((resolvePromise) => {
    const binPath = resolve(rootDir, 'node_modules', '.bin', `${name}${binExt}`);
    const child = spawn(binPath, args, {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    child.on('error', (err) => {
      console.error(`[build] failed to start ${name}:`, err.message);
      resolvePromise(1);
    });
    child.on('exit', (code, signal) => {
      if (signal) {
        console.error(`[build] ${name} exited with signal ${signal}`);
        resolvePromise(1);
        return;
      }
      resolvePromise(code ?? 1);
    });
  });
}

// Run TypeScript typechecking and Vite bundling concurrently so total build
// time is bounded by the slower of the two instead of their sum.
const [tscCode, viteCode] = await Promise.all([
  runLocalBin('tsc', ['--noEmit']),
  runLocalBin('vite', ['build']),
]);

if (tscCode !== 0 || viteCode !== 0) {
  process.exit(tscCode || viteCode);
}
