import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ESM_REQUIRE_BANNER =
  "import { createRequire as __moyuCreateRequire } from 'node:module'; const require = __moyuCreateRequire(import.meta.url);";

await build({
  entryPoints: [path.join(root, 'src', 'server', 'index.ts')],
  outfile: path.join(root, 'dist', 'server.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  banner: { js: ESM_REQUIRE_BANNER },
  sourcemap: false,
});

await build({
  entryPoints: [path.join(root, 'src', 'cli', 'index.ts')],
  outfile: path.join(root, 'dist', 'cli.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  banner: { js: ESM_REQUIRE_BANNER },
  sourcemap: false,
});

console.log('Built standalone self-contained dist/server.js and dist/cli.js');
