import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nodeExe = process.execPath;

execFileSync(nodeExe, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
  cwd: root,
  stdio: 'inherit',
});

execFileSync(nodeExe, [path.join(root, 'scripts', 'build-server.mjs')], {
  cwd: root,
  stdio: 'inherit',
});

execFileSync(nodeExe, [path.join(root, 'scripts', 'pack-vsix.mjs')], {
  cwd: root,
  stdio: 'inherit',
});

execFileSync(nodeExe, [path.join(root, 'dist', 'cli.js'), 'setup'], {
  cwd: root,
  stdio: 'inherit',
});
