import fs from 'node:fs';
import path from 'node:path';
import type { ChameleonSnippet } from './types.js';

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.py', '.go', '.rs', '.java', '.vue', '.c', '.cpp']);
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage', 'out', '.turbo', 'target']);

const FALLBACK_SNIPPETS: ChameleonSnippet[] = [
  {
    filePath: 'src/runtime/scheduler.ts',
    startLine: 42,
    lines: [
      'export interface BatchFlushOptions {',
      '  readonly maxConcurrency: number;',
      '  readonly deadlineMs: number;',
      '}',
      '',
      'export async function drainPendingQueue(opts: BatchFlushOptions): Promise<number> {',
      '  const startedAt = performance.now();',
      '  let processed = 0;',
      '  while (processed < opts.maxConcurrency && performance.now() - startedAt < opts.deadlineMs) {',
      '    processed += 1;',
      '  }',
      '  return processed;',
      '}',
    ],
  },
  {
    filePath: 'src/cache/lruIndex.ts',
    startLine: 108,
    lines: [
      'export function reconcileSnapshot<T extends { id: string }>(',
      '  prev: ReadonlyMap<string, T>,',
      '  incoming: readonly T[],',
      '): Map<string, T> {',
      '  const next = new Map<string, T>(prev);',
      '  for (const item of incoming) {',
      '    next.set(item.id, item);',
      '  }',
      '  return next;',
      '}',
    ],
  },
];

function collectCodeFiles(dir: string, out: string[], depth = 0): void {
  if (depth > 3 || out.length >= 16) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (out.length >= 16) break;
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORE_DIRS.has(entry.name)) {
        collectCodeFiles(full, out, depth + 1);
      }
    } else if (entry.isFile() && CODE_EXTS.has(path.extname(entry.name).toLowerCase())) {
      try {
        const st = fs.statSync(full);
        if (st.size > 120 && st.size < 120_000) {
          out.push(full);
        }
      } catch {
        // ignore unreadable file
      }
    }
  }
}

export function scanWorkspaceSnippets(workspaceDir?: string): ChameleonSnippet[] {
  const root = workspaceDir && fs.existsSync(workspaceDir) ? path.resolve(workspaceDir) : process.cwd();
  const files: string[] = [];
  collectCodeFiles(root, files, 0);

  const snippets: ChameleonSnippet[] = [];
  for (const file of files) {
    if (snippets.length >= 10) break;
    try {
      const raw = fs.readFileSync(file, 'utf-8');
      const allLines = raw
        .replace(/\r\n/g, '\n')
        .split('\n')
        .filter((l) => !/微信读书|摸鱼|老板键|weread\.qq\.com/i.test(l));

      if (allLines.length < 6) continue;
      const rel = path.relative(root, file).replace(/\\/g, '/');

      // Extract up to 2 clean code chunks from each file for diverse file coverage
      let perFile = 0;
      for (let start = 0; start < Math.min(allLines.length - 5, 60); start += 18) {
        const chunk = allLines.slice(start, start + 10);
        if (chunk.some((l) => l.trim().length > 0)) {
          snippets.push({
            filePath: rel || path.basename(file),
            startLine: start + 1,
            lines: chunk,
          });
          perFile += 1;
        }
        if (perFile >= 2 || snippets.length >= 12) break;
      }
    } catch {
      // skip
    }
  }

  return snippets.length > 0 ? snippets : FALLBACK_SNIPPETS;
}
