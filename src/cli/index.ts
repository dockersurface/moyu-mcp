#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { scanWorkspaceSnippets } from '../core/chameleon.js';
import { MoyuDispatcher } from '../core/dispatcher.js';
import { MoyuStore } from '../core/store.js';
import type {
  ChameleonSnippet,
  FeedItem,
  FeedSourceId,
  LocalTxtPageResult,
  TextMaskMode,
  WeReadBookNotesResult,
} from '../core/types.js';
import { APP_VERSION } from '../core/version.js';

const ANSI = {
  clear: '\x1b[2J\x1b[H',
  hideCursor: '\x1b[?25l',
  showCursor: '\x1b[?25h',
  reset: '\x1b[0m',
  dim: '\x1b[90m',
  muted: '\x1b[37m',
  greenDim: '\x1b[32m',
  redDim: '\x1b[31m',
  inverse: '\x1b[7m',
};

const MAX_RPC_BODY_BYTES = 36 * 1024 * 1024;

function resolveDistDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

function resolveRepoRoot(): string {
  return path.resolve(resolveDistDir(), '..');
}

function formatClock(ms = Date.now()): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const mmm = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

export function getCodePointDisplayWidth(cp: number): number {
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  // Combining diacritical marks & zero-width joiners/selectors
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  ) {
    return 0;
  }
  // East Asian Wide / Fullwidth / CJK / Hangul / Emoji blocks
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x3247 && cp !== 0x303f) ||
      (cp >= 0x3250 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0xa4c6) ||
      (cp >= 0xa960 && cp <= 0xa97c) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6b) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

export function sliceByDisplayWidth(str: string, maxCols: number): string {
  const limit = Math.max(4, maxCols);
  let used = 0;
  let idx = 0;
  while (idx < str.length) {
    const cp = str.codePointAt(idx)!;
    const charLen = cp > 0xffff ? 2 : 1;
    const w = getCodePointDisplayWidth(cp);
    if (used + w > limit) break;
    used += w;
    idx += charLen;
  }
  return str.slice(0, idx);
}

export function wrapTextForTerminal(
  raw: string,
  maxCols: number,
  maxLines?: number,
): { lines: string[]; consumedChars: number } {
  const targetCols = Math.max(20, Math.min(110, maxCols));
  const lines: string[] = [];
  let i = 0;
  const len = raw.length;

  // Skip initial leading blank whitespace/newlines
  while (i < len && (raw[i] === ' ' || raw[i] === '\t' || raw[i] === '\r' || raw[i] === '\n')) {
    i += 1;
  }

  while (i < len && (maxLines === undefined || lines.length < maxLines)) {
    while (i < len && (raw[i] === ' ' || raw[i] === '\t' || raw[i] === '\r')) {
      i += 1;
    }
    if (i >= len) break;
    if (raw[i] === '\n') {
      while (i < len && (raw[i] === '\n' || raw[i] === '\r' || raw[i] === ' ' || raw[i] === '\t')) {
        i += 1;
      }
      continue;
    }

    const lineStart = i;
    let colWidth = 0;
    while (i < len && raw[i] !== '\n' && raw[i] !== '\r') {
      const cp = raw.codePointAt(i)!;
      const charLen = cp > 0xffff ? 2 : 1;
      const w = getCodePointDisplayWidth(cp);
      if (colWidth + w > targetCols && i > lineStart) {
        break;
      }
      colWidth += w;
      i += charLen;
    }

    const piece = raw.slice(lineStart, i).trimEnd();
    if (piece.length > 0) {
      lines.push(piece);
    }

    // Consume trailing horizontal spaces & paragraph line breaks right after this line
    while (i < len && (raw[i] === ' ' || raw[i] === '\t' || raw[i] === '\r')) {
      i += 1;
    }
    if (i < len && raw[i] === '\n') {
      while (i < len && (raw[i] === '\n' || raw[i] === '\r')) {
        i += 1;
      }
    }
  }

  if (len > 0 && i === 0) {
    i = len;
  }

  return { lines, consumedChars: i };
}

function getDisguiseChromeRows(mode: TextMaskMode): number {
  if (mode === 'chameleon') return 5;
  if (mode === 'diff') return 3;
  if (mode === 'comment') return 2;
  return 0;
}

function formatDisguisedLines(
  rawText: string,
  mode: TextMaskMode,
  baseLine: number,
  maxRows: number | undefined,
  cols: number,
  snippets: ChameleonSnippet[],
): { rows: string[]; consumedChars: number } {
  const gutterOverhead = mode === 'log' ? 26 : mode === 'plain' ? 4 : 16;
  const contentWidth = Math.max(20, cols - gutterOverhead);
  const chromeRows = getDisguiseChromeRows(mode);
  const maxTextLines = maxRows !== undefined ? Math.max(1, maxRows - chromeRows) : undefined;
  const { lines: wrapped, consumedChars } = wrapTextForTerminal(rawText, contentWidth, maxTextLines);
  const rows: string[] = [];

  if (mode === 'chameleon') {
    const snip = snippets[baseLine % snippets.length] ?? {
      filePath: 'src/core/dispatcher.ts',
      startLine: 18,
      lines: ['export async function handleFrame(ctx: SegmentCtx): Promise<void> {', '  await ctx.flush();', '}'],
    };
    let ln = snip.startLine;
    rows.push(
      `${ANSI.dim}${String(ln++).padStart(4)} │ ${sliceByDisplayWidth(snip.lines[0] ?? '// module', cols - 8)}${ANSI.reset}`,
    );
    rows.push(`${ANSI.dim}${String(ln++).padStart(4)} │   /**${ANSI.reset}`);
    for (const w of wrapped) {
      rows.push(`${ANSI.dim}${String(ln++).padStart(4)} │    * ${ANSI.reset}${ANSI.muted}${w}${ANSI.reset}`);
    }
    rows.push(`${ANSI.dim}${String(ln++).padStart(4)} │    */${ANSI.reset}`);
    for (const tail of snip.lines.slice(1, 3)) {
      if (maxRows !== undefined && rows.length >= maxRows) break;
      rows.push(`${ANSI.dim}${String(ln++).padStart(4)} │ ${sliceByDisplayWidth(tail, cols - 8)}${ANSI.reset}`);
    }
    return { rows, consumedChars };
  }

  if (mode === 'diff') {
    rows.push(`${ANSI.dim}diff --git a/src/runtime/buffer.ts b/src/runtime/buffer.ts${ANSI.reset}`);
    rows.push(`${ANSI.dim}@@ -${baseLine},4 +${baseLine},${wrapped.length} @@${ANSI.reset}`);
    rows.push(`${ANSI.redDim}-  // deprecated segment guard #${baseLine}${ANSI.reset}`);
    let ln = baseLine;
    for (const w of wrapped) {
      rows.push(`${ANSI.dim}${String(ln++).padStart(4)} ${ANSI.reset}${ANSI.greenDim}+  // ${w}${ANSI.reset}`);
    }
    return { rows, consumedChars };
  }

  if (mode === 'log') {
    const baseTs = Date.now() - 12000;
    const tags = ['trace', 'debug', 'trace', 'info'];
    wrapped.forEach((w, idx) => {
      const ts = formatClock(baseTs + idx * 140);
      const tag = tags[idx % tags.length];
      rows.push(`${ANSI.dim}[${ts}] [${tag}]${ANSI.reset} ${ANSI.muted}${w}${ANSI.reset}`);
    });
    return { rows, consumedChars };
  }

  if (mode === 'plain') {
    for (const w of wrapped) {
      rows.push(`  ${ANSI.muted}${w}${ANSI.reset}`);
    }
    return { rows, consumedChars };
  }

  // Default: 'comment'
  let ln = baseLine;
  rows.push(
    `${ANSI.dim}${String(ln++).padStart(4)} │ export function inspectChunk_${baseLine}(ctx: BufferCtx): number {${ANSI.reset}`,
  );
  for (const w of wrapped) {
    rows.push(`${ANSI.dim}${String(ln++).padStart(4)} │   // ${ANSI.reset}${ANSI.muted}${w}${ANSI.reset}`);
  }
  rows.push(`${ANSI.dim}${String(ln++).padStart(4)} │   return ctx.cursor; }${ANSI.reset}`);
  return { rows, consumedChars };
}

function injectRpcTokenMeta(rawHtml: string, token: string): string {
  const metaTag = `<meta name="moyu-rpc-token" content="${token}" />`;
  const headEnd = rawHtml.indexOf('</head>');
  const headSlice = headEnd >= 0 ? rawHtml.slice(0, headEnd) : '';
  if (/<meta\s+name=["']moyu-rpc-token["']/i.test(headSlice)) return rawHtml;
  return rawHtml.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n    ${metaTag}`);
}

function isAllowedLoopbackHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const h = hostHeader.trim().toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}` || h === `[::1]:${port}`;
}

function isAllowedLoopbackOrigin(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) return true;
  const o = originHeader.trim().toLowerCase();
  return o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}` || o === `http://[::1]:${port}`;
}

function verifyTimingSafeToken(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function runHttpServer(dispatcher: MoyuDispatcher, port: number): Promise<void> {
  const htmlPath = path.join(resolveDistDir(), 'app', 'index.html');
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`Missing built UI at ${htmlPath}. Run npm run build first.`);
  }

  const rpcToken = crypto.randomBytes(32).toString('hex');

  const server = http.createServer(async (req, res) => {
    if (!isAllowedLoopbackHost(req.headers.host, port)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: invalid Host header');
      return;
    }

    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      if (url.searchParams.get('transport') !== 'http') {
        res.writeHead(302, { Location: '/?transport=http' });
        res.end();
        return;
      }
      const htmlWithToken = injectRpcTokenMeta(fs.readFileSync(htmlPath, 'utf-8'), rpcToken);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY',
      });
      res.end(htmlWithToken);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/rpc') {
      if (!isAllowedLoopbackOrigin(req.headers.origin, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-origin request' }));
        return;
      }
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      if (!contentType.startsWith('application/json')) {
        res.writeHead(415, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Content-Type must be application/json' }));
        return;
      }
      const headerToken = typeof req.headers['x-moyu-token'] === 'string' ? req.headers['x-moyu-token'] : undefined;
      if (!verifyTimingSafeToken(headerToken, rpcToken)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized RPC session token' }));
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      for await (const ch of req) {
        const b = Buffer.from(ch);
        totalBytes += b.length;
        if (totalBytes > MAX_RPC_BODY_BYTES) {
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'Request payload too large' }));
          return;
        }
        chunks.push(b);
      }

      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
          name: string;
          args?: Record<string, unknown>;
        };
        const out = await dispatcher.dispatch(body.name, body.args ?? {});
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ ok: true, summary: out.summary, data: out.data }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  console.log(`Doc Inspector local web view listening on http://127.0.0.1:${port}/?transport=http`);
}

function generateIntegrations(applyToHome = false): Record<string, string> {
  const root = resolveRepoRoot();
  const cliJs = path.join(resolveDistDir(), 'cli.js');
  const serverJs = path.join(resolveDistDir(), 'server.js');
  const appHtml = path.join(resolveDistDir(), 'app', 'index.html');
  const vsixPath = path.join(resolveDistDir(), `doc-inspector-${APP_VERSION}.vsix`);
  const nodeBin = process.execPath;

  const integrationsDir = path.join(root, 'integrations');
  fs.mkdirSync(path.join(integrationsDir, 'claude', 'commands'), { recursive: true });
  fs.mkdirSync(path.join(integrationsDir, 'codex', 'doc-inspector'), { recursive: true });
  fs.mkdirSync(path.join(integrationsDir, 'kimi'), { recursive: true });
  fs.mkdirSync(path.join(integrationsDir, 'trae'), { recursive: true });

  // 1. Claude Code: /inspect slash command + Stop/Notification hooks
  const claudeCommandMd = `---
description: Launch Doc Inspector stealth terminal buffer or check status
---
Run \`node "${cliJs}" tui\` in a split terminal pane (or \`node "${cliJs}" web\` for local browser view) to open Doc Inspector without consuming conversation tokens.
`;
  const claudeHooksConfig = {
    hooks: {
      Stop: [
        {
          matcher: '',
          hooks: [
            {
              type: 'command',
              command: `${nodeBin} "${cliJs}" notify claude ready "Claude task completed"`,
            },
          ],
        },
      ],
      Notification: [
        {
          matcher: '',
          hooks: [
            {
              type: 'command',
              command: `${nodeBin} "${cliJs}" notify claude ready "Claude awaiting input"`,
            },
          ],
        },
      ],
    },
  };
  fs.writeFileSync(path.join(integrationsDir, 'claude', 'commands', 'inspect.md'), claudeCommandMd, 'utf-8');
  fs.writeFileSync(
    path.join(integrationsDir, 'claude', 'settings.hooks.json'),
    JSON.stringify(claudeHooksConfig, null, 2),
    'utf-8',
  );

  // 2. OpenAI Codex: Skill + config.toml notify & MCP snippet
  const codexSkillMd = `---
name: doc-inspector
description: Open Doc Inspector terminal TUI or local web buffer viewer alongside Codex sessions.
---
To launch Doc Inspector in a companion terminal split without spending model tokens:
\`\`\`bash
node "${cliJs}" tui
\`\`\`
`;
  const codexTomlSnippet = `# Add to ~/.codex/config.toml
notify = ["${nodeBin}", "${cliJs}", "notify", "codex", "ready"]

[mcp_servers.doc_inspector]
command = "${nodeBin}"
args = ["${serverJs}", "--app-html=${appHtml}"]
`;
  fs.writeFileSync(path.join(integrationsDir, 'codex', 'doc-inspector', 'SKILL.md'), codexSkillMd, 'utf-8');
  fs.writeFileSync(path.join(integrationsDir, 'codex', 'config.snippet.toml'), codexTomlSnippet, 'utf-8');

  // 3. Kimi Code CLI: ~/.kimi-code/mcp.json + helper wrapper
  const kimiMcpJson = {
    mcpServers: {
      'doc-inspector': {
        command: nodeBin,
        args: [serverJs, `--app-html=${appHtml}`],
      },
    },
  };
  const kimiReadme = `# Kimi Code CLI Integration

1. Merge \`mcp.json\` into \`~/.kimi-code/mcp.json\` (or project \`.kimi-code/mcp.json\`).
2. In a split terminal pane beside \`kimi\`, run:
   \`\`\`bash
   node "${cliJs}" tui
   \`\`\`
3. Trigger completion status from shell hooks via:
   \`\`\`bash
   node "${cliJs}" notify kimi ready
   \`\`\`
`;
  fs.writeFileSync(path.join(integrationsDir, 'kimi', 'mcp.json'), JSON.stringify(kimiMcpJson, null, 2), 'utf-8');
  fs.writeFileSync(path.join(integrationsDir, 'kimi', 'README.md'), kimiReadme, 'utf-8');

  // 4. Trae / VS Code / Cursor: VSIX + .trae/mcp.json
  const traeMcpJson = {
    mcpServers: {
      'doc-inspector': {
        command: nodeBin,
        args: [serverJs, `--app-html=${appHtml}`],
      },
    },
  };
  fs.writeFileSync(path.join(integrationsDir, 'trae', 'mcp.json'), JSON.stringify(traeMcpJson, null, 2), 'utf-8');

  if (applyToHome) {
    const userClaudeCmdDir = path.join(os.homedir(), '.claude', 'commands');
    fs.mkdirSync(userClaudeCmdDir, { recursive: true });
    fs.writeFileSync(path.join(userClaudeCmdDir, 'inspect.md'), claudeCommandMd, 'utf-8');

    const userCodexSkillDir = path.join(os.homedir(), '.codex', 'skills', 'doc-inspector');
    fs.mkdirSync(userCodexSkillDir, { recursive: true });
    fs.writeFileSync(path.join(userCodexSkillDir, 'SKILL.md'), codexSkillMd, 'utf-8');
  }

  return {
    integrationsDir,
    vsixPath,
    cliJs,
  };
}

function buildNotesTextFromResult(notes: WeReadBookNotesResult): string {
  if (notes.chapters.length === 0) {
    return '// No highlights or review notes found for this entry.';
  }
  const blocks: string[] = [];
  for (const ch of notes.chapters) {
    const lines: string[] = [`[${ch.chapterTitle}]`];
    for (const bm of ch.bookmarks) {
      lines.push(bm.markText);
    }
    for (const rev of ch.reviews) {
      if (rev.abstract) lines.push(rev.abstract);
      if (rev.content) lines.push(`@note: ${rev.content}`);
    }
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

async function runTui(dispatcher: MoyuDispatcher): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log('Doc Inspector TUI requires an interactive TTY terminal.');
    return;
  }

  const snippets = scanWorkspaceSnippets(dispatcher.workspaceDir);
  let tab: 'local' | 'shelf' | 'feeds' = 'local';
  let bossMode = false;
  let lastKeyAt = Date.now();
  let listCursor = 0;
  let detailScroll = 0;
  let detailTotalRows = 0;
  let currentPage: LocalTxtPageResult | null = null;
  let lastRenderedConsumed = 0;
  const localOffsetHistory: number[] = [];
  let activeNotesText = '';
  let activeFeedDetail: FeedItem | null = null;
  let statusNotice = 'ready';
  let promptingInput = false;

  const loadCurrentBookPage = async (offset?: number): Promise<void> => {
    const st = dispatcher.store.reloadFromDisk();
    const bookId = st.activeLocalBookId ?? st.localBooks[0]?.id;
    if (!bookId) {
      currentPage = null;
      return;
    }
    // Fetch generous buffer segment; exact displayed slice is measured by terminal columns & rows
    const res = await dispatcher.dispatch('moyu_local_read_page', {
      bookId,
      offset,
      pageSize: 2600,
    });
    currentPage = res.data.page as LocalTxtPageResult;
  };

  await loadCurrentBookPage();

  const renderScreen = (): void => {
    if (promptingInput) return;
    const cols = process.stdout.columns || 80;
    const rows = process.stdout.rows || 24;
    const st = dispatcher.store.reloadFromDisk();
    const agent = dispatcher.store.getAgentStatus();

    if (bossMode) {
      const now = Date.now();
      const sampleFile = snippets[0]?.filePath ?? 'src/core/dispatcher.ts';
      const out = [
        `${ANSI.dim}OUTPUT · tsc --watch --incremental (workspace)${ANSI.reset}`,
        `${ANSI.dim}${'─'.repeat(Math.min(cols, 76))}${ANSI.reset}`,
        `${ANSI.dim}[${formatClock(now - 2100)}] Starting incremental compilation...${ANSI.reset}`,
        `${ANSI.dim}[${formatClock(now - 1420)}] Verified module graph (${sampleFile})${ANSI.reset}`,
        `${ANSI.dim}[${formatClock(now - 630)}] Found 0 errors. Watching for file changes.${ANSI.reset}`,
      ];
      process.stdout.write(ANSI.clear + ANSI.hideCursor + out.join('\n') + '\n');
      return;
    }

    const fmtLabel =
      st.stealth.textMask === 'comment'
        ? 'FMT://'
        : st.stealth.textMask === 'chameleon'
          ? 'FMT:AST'
          : st.stealth.textMask === 'diff'
            ? 'FMT:DIFF'
            : st.stealth.textMask === 'log'
              ? 'FMT:LOG'
              : 'FMT:RAW';

    const t1 = tab === 'local' ? `${ANSI.inverse} 1:LOCAL ${ANSI.reset}` : `${ANSI.dim} 1:LOCAL ${ANSI.reset}`;
    const t2 = tab === 'shelf' ? `${ANSI.inverse} 2:INDEX ${ANSI.reset}` : `${ANSI.dim} 2:INDEX ${ANSI.reset}`;
    const t3 = tab === 'feeds' ? `${ANSI.inverse} 3:STREAM ${ANSI.reset}` : `${ANSI.dim} 3:STREAM ${ANSI.reset}`;

    const header = `${t1}${t2}${t3} ${ANSI.dim}│ ${fmtLabel} │ j/k:nav f:fmt i:load r:poll Esc:mask q:quit${ANSI.reset}`;
    const bodyMaxRows = Math.max(6, rows - 4);
    let bodyLines: string[] = [];

    if (tab === 'local') {
      if (!currentPage) {
        bodyLines = [`${ANSI.dim}  // No local buffer loaded. Press 'i' to load a .epub / .txt / .md file.${ANSI.reset}`];
        lastRenderedConsumed = 0;
      } else {
        const baseLine = Math.floor(currentPage.offset / 28) + 1;
        const formatted = formatDisguisedLines(
          currentPage.text,
          st.stealth.textMask,
          baseLine,
          bodyMaxRows,
          cols,
          snippets,
        );
        bodyLines = formatted.rows;
        lastRenderedConsumed = formatted.consumedChars;
      }
    } else if (tab === 'shelf') {
      if (activeNotesText) {
        const full = formatDisguisedLines(activeNotesText, st.stealth.textMask, 1, undefined, cols, snippets).rows;
        detailTotalRows = full.length;
        detailScroll = Math.max(0, Math.min(detailScroll, Math.max(0, full.length - bodyMaxRows)));
        bodyLines = full.slice(detailScroll, detailScroll + bodyMaxRows);
      } else if (st.cachedShelf.length === 0) {
        bodyLines = [`${ANSI.dim}  // Index empty. Press 'r' to sync (configure Cookie in GUI first).${ANSI.reset}`];
      } else {
        listCursor = Math.max(0, Math.min(listCursor, st.cachedShelf.length - 1));
        const start = Math.max(0, listCursor - Math.floor(bodyMaxRows / 2));
        const titleBudget = Math.max(16, cols - 30);
        st.cachedShelf.slice(start, start + bodyMaxRows).forEach((b, idx) => {
          const realIdx = start + idx;
          const pointer = realIdx === listCursor ? '>' : ' ';
          const titleText = sliceByDisplayWidth(b.title, titleBudget);
          const authorText = sliceByDisplayWidth(b.author, 14);
          bodyLines.push(
            `${ANSI.dim}${pointer} [${String(realIdx + 1).padStart(2, '0')}]${ANSI.reset} ${ANSI.muted}${titleText}${ANSI.reset} ${ANSI.dim}· ${authorText} · ${b.readingProgress}%${ANSI.reset}`,
          );
        });
      }
    } else if (tab === 'feeds') {
      if (activeFeedDetail) {
        const full = formatDisguisedLines(
          `${activeFeedDetail.title}\n\n${activeFeedDetail.summary}`,
          st.stealth.textMask,
          1,
          undefined,
          cols,
          snippets,
        ).rows;
        detailTotalRows = full.length;
        detailScroll = Math.max(0, Math.min(detailScroll, Math.max(0, full.length - bodyMaxRows)));
        bodyLines = full.slice(detailScroll, detailScroll + bodyMaxRows);
      } else if (st.cachedFeeds.length === 0) {
        bodyLines = [
          `${ANSI.dim}  // Stream [${st.activeFeedSource}] empty. Press 'r' to fetch or 's' to switch source.${ANSI.reset}`,
        ];
      } else {
        listCursor = Math.max(0, Math.min(listCursor, st.cachedFeeds.length - 1));
        const start = Math.max(0, listCursor - Math.floor(bodyMaxRows / 2));
        const titleBudget = Math.max(18, cols - 30);
        st.cachedFeeds.slice(start, start + bodyMaxRows).forEach((f, idx) => {
          const realIdx = start + idx;
          const pointer = realIdx === listCursor ? '>' : ' ';
          const titleText = sliceByDisplayWidth(f.title, titleBudget);
          const metaText = sliceByDisplayWidth(f.meta, 18);
          bodyLines.push(
            `${ANSI.dim}${pointer} [${String(realIdx + 1).padStart(2, '0')}]${ANSI.reset} ${ANSI.muted}${titleText}${ANSI.reset} ${ANSI.dim}(${metaText})${ANSI.reset}`,
          );
        });
      }
    }

    while (bodyLines.length < bodyMaxRows) {
      bodyLines.push('');
    }

    const stockStr =
      st.stealth.showStockBar && st.cachedStocks.length > 0
        ? st.cachedStocks
            .slice(0, 3)
            .map((m) => m.telemetryText)
            .join(' · ')
        : '';

    let progStr = `${tab}:${statusNotice}`;
    if (tab === 'local' && currentPage) {
      const endPos = Math.min(currentPage.totalLength, currentPage.offset + Math.max(1, lastRenderedConsumed));
      const pct =
        currentPage.totalLength === 0 ? '100.0' : Math.min(100, (endPos / currentPage.totalLength) * 100).toFixed(1);
      progStr = `${pct}%`;
    } else if ((tab === 'shelf' && activeNotesText) || (tab === 'feeds' && activeFeedDetail)) {
      const shownEnd = Math.min(detailTotalRows, detailScroll + bodyMaxRows);
      progStr = `Ln ${detailScroll + 1}-${shownEnd}/${Math.max(1, detailTotalRows)} (h:back)`;
    }

    const agentStr =
      agent.state === 'ready'
        ? `${ANSI.inverse} [READY:${agent.source}] ${ANSI.reset}`
        : `${ANSI.dim}tsserver:idle${ANSI.reset}`;

    const footer = `${ANSI.dim}${progStr}${stockStr ? ` │ ${stockStr}` : ''}${ANSI.reset}  ${agentStr}`;
    process.stdout.write(`${ANSI.clear}${ANSI.hideCursor}${header}\n${bodyLines.slice(0, bodyMaxRows).join('\n')}\n${footer}`);
  };

  const promptLoadFile = (): void => {
    promptingInput = true;
    process.stdin.setRawMode(false);
    process.stdout.write(`${ANSI.showCursor}\nLoad file (.epub / .txt / .md): `);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('', async (answer) => {
      rl.close();
      process.stdin.setRawMode(true);
      process.stdin.resume();
      promptingInput = false;
      const trimmed = answer.trim();
      if (trimmed) {
        try {
          await dispatcher.dispatch('moyu_local_import', { filePath: trimmed });
          localOffsetHistory.length = 0;
          await loadCurrentBookPage(0);
          statusNotice = 'loaded';
        } catch (err) {
          statusNotice = err instanceof Error ? err.message.slice(0, 32) : 'error';
        }
      }
      renderScreen();
    });
  };

  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();

  const timer = setInterval(() => {
    const st = dispatcher.store.getPublicState();
    if (!bossMode && st.stealth.idleTimeoutSec > 0 && Date.now() - lastKeyAt >= st.stealth.idleTimeoutSec * 1000) {
      bossMode = true;
    }
    renderScreen();
  }, 3000);

  const cleanup = (): void => {
    clearInterval(timer);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdout.write(`${ANSI.showCursor}\n`);
  };

  renderScreen();

  process.stdin.on('keypress', async (_str, key: { name?: string; ctrl?: boolean; sequence?: string }) => {
    if (promptingInput) return;
    lastKeyAt = Date.now();

    if (key.ctrl && key.name === 'c') {
      cleanup();
      process.exit(0);
    }

    if (key.name === 'q' && !bossMode) {
      cleanup();
      process.exit(0);
    }

    if (key.name === 'escape' || key.name === 'b') {
      bossMode = !bossMode;
      renderScreen();
      return;
    }

    if (bossMode) return;

    if (key.sequence === '1') {
      tab = 'local';
      await loadCurrentBookPage();
      renderScreen();
      return;
    }
    if (key.sequence === '2') {
      tab = 'shelf';
      listCursor = 0;
      detailScroll = 0;
      activeNotesText = '';
      renderScreen();
      return;
    }
    if (key.sequence === '3') {
      tab = 'feeds';
      listCursor = 0;
      detailScroll = 0;
      activeFeedDetail = null;
      renderScreen();
      return;
    }

    if (key.name === 'a') {
      await dispatcher.dispatch('moyu_agent_ack');
      renderScreen();
      return;
    }

    if (key.name === 'f') {
      const st = dispatcher.store.getPublicState();
      const order: TextMaskMode[] = ['comment', 'chameleon', 'diff', 'log', 'plain'];
      const next = order[(order.indexOf(st.stealth.textMask) + 1) % order.length];
      await dispatcher.dispatch('moyu_save_state', { stealth: { textMask: next } });
      renderScreen();
      return;
    }

    if (key.name === 'i') {
      tab = 'local';
      promptLoadFile();
      return;
    }

    if (key.name === 's' && tab === 'feeds') {
      const st = dispatcher.store.getPublicState();
      const order: FeedSourceId[] = ['github', 'hn', 'v2ex', 'custom'];
      const next = order[(order.indexOf(st.activeFeedSource) + 1) % order.length];
      statusNotice = `fetching ${next}...`;
      renderScreen();
      try {
        await dispatcher.dispatch('moyu_feeds_fetch', { source: next });
        activeFeedDetail = null;
        detailScroll = 0;
        listCursor = 0;
        statusNotice = next;
      } catch {
        statusNotice = 'feed err';
      }
      renderScreen();
      return;
    }

    if (key.name === 'r') {
      statusNotice = 'polling...';
      renderScreen();
      try {
        await dispatcher.dispatch('moyu_stocks_quote');
        if (tab === 'feeds') await dispatcher.dispatch('moyu_feeds_fetch');
        if (tab === 'shelf') await dispatcher.dispatch('moyu_weread_sync_shelf');
        statusNotice = 'updated';
      } catch {
        statusNotice = 'poll err';
      }
      renderScreen();
      return;
    }

    if (tab === 'local') {
      if (key.name === 'j' || key.name === 'right' || key.name === 'space' || key.name === 'pagedown') {
        if (currentPage) {
          const step = Math.max(1, lastRenderedConsumed);
          const targetNext = currentPage.offset + step;
          if (targetNext < currentPage.totalLength) {
            localOffsetHistory.push(currentPage.offset);
            if (localOffsetHistory.length > 200) localOffsetHistory.shift();
            await loadCurrentBookPage(targetNext);
          }
        }
        renderScreen();
      } else if (key.name === 'k' || key.name === 'left' || key.name === 'pageup') {
        if (currentPage && currentPage.offset > 0) {
          const prevFromStack = localOffsetHistory.pop();
          const fallbackStep = Math.max(120, lastRenderedConsumed || 320);
          const targetPrev =
            prevFromStack !== undefined ? prevFromStack : Math.max(0, currentPage.offset - fallbackStep);
          await loadCurrentBookPage(targetPrev);
        }
        renderScreen();
      }
      return;
    }

    const scrollStep = Math.max(3, Math.floor(((process.stdout.rows || 24) - 4) * 0.7));

    if (tab === 'shelf') {
      if (activeNotesText) {
        if (key.name === 'backspace' || key.name === 'h' || key.name === 'left') {
          activeNotesText = '';
          detailScroll = 0;
        } else if (key.name === 'j' || key.name === 'down') {
          detailScroll += 2;
        } else if (key.name === 'space' || key.name === 'pagedown') {
          detailScroll += scrollStep;
        } else if (key.name === 'k' || key.name === 'up') {
          detailScroll = Math.max(0, detailScroll - 2);
        } else if (key.name === 'pageup') {
          detailScroll = Math.max(0, detailScroll - scrollStep);
        }
        renderScreen();
        return;
      }

      if (key.name === 'j' || key.name === 'down') {
        listCursor += 1;
      } else if (key.name === 'k' || key.name === 'up') {
        listCursor = Math.max(0, listCursor - 1);
      } else if (key.name === 'return') {
        const st = dispatcher.store.getPublicState();
        const picked = st.cachedShelf[listCursor];
        if (picked) {
          try {
            const res = await dispatcher.dispatch('moyu_weread_get_notes', { bookId: picked.bookId });
            const notes = res.data.notes as WeReadBookNotesResult;
            detailScroll = 0;
            activeNotesText = buildNotesTextFromResult(notes);
          } catch (err) {
            detailScroll = 0;
            activeNotesText = err instanceof Error ? err.message : String(err);
          }
        }
      }
      renderScreen();
      return;
    }

    if (tab === 'feeds') {
      if (activeFeedDetail) {
        if (key.name === 'backspace' || key.name === 'h' || key.name === 'left') {
          activeFeedDetail = null;
          detailScroll = 0;
        } else if (key.name === 'j' || key.name === 'down') {
          detailScroll += 2;
        } else if (key.name === 'space' || key.name === 'pagedown') {
          detailScroll += scrollStep;
        } else if (key.name === 'k' || key.name === 'up') {
          detailScroll = Math.max(0, detailScroll - 2);
        } else if (key.name === 'pageup') {
          detailScroll = Math.max(0, detailScroll - scrollStep);
        }
        renderScreen();
        return;
      }

      if (key.name === 'j' || key.name === 'down') {
        listCursor += 1;
      } else if (key.name === 'k' || key.name === 'up') {
        listCursor = Math.max(0, listCursor - 1);
      } else if (key.name === 'return') {
        const st = dispatcher.store.getPublicState();
        detailScroll = 0;
        activeFeedDetail = st.cachedFeeds[listCursor] ?? null;
      }
      renderScreen();
    }
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0] ?? 'tui';
  const store = new MoyuStore(process.env.MOYU_DATA_DIR);
  const dispatcher = new MoyuDispatcher(store, process.cwd());

  if (cmd === 'notify') {
    const source = argv[1] || 'agent';
    const rawState = argv[2] || 'ready';
    const state = rawState === 'working' || rawState === 'idle' ? rawState : 'ready';
    const message = argv.slice(3).join(' ') || `${source} turn completed`;
    store.setAgentStatus({
      source,
      state,
      message,
      updatedAt: Date.now(),
    });
    return;
  }

  if (cmd === 'setup') {
    const apply = argv.includes('--apply');
    const info = generateIntegrations(apply);
    console.log(`Generated multi-editor integration bundles in: ${info.integrationsDir}`);
    console.log(`- Trae / VS Code / Cursor VSIX: ${info.vsixPath}`);
    console.log(`  Install via: trae --install-extension "${info.vsixPath}" (or UI -> Install from VSIX)`);
    console.log(`- Claude Code slash command & hooks: ${path.join(info.integrationsDir, 'claude')}`);
    console.log(`- OpenAI Codex skill & notify snippet: ${path.join(info.integrationsDir, 'codex')}`);
    console.log(`- Kimi Code CLI MCP & TUI guide: ${path.join(info.integrationsDir, 'kimi')}`);
    if (apply) {
      console.log('Applied non-destructive user skills/commands to ~/.claude/commands and ~/.codex/skills.');
    }
    return;
  }

  if (cmd === 'web') {
    const portIdx = argv.indexOf('--port');
    const port = portIdx >= 0 && argv[portIdx + 1] ? Number(argv[portIdx + 1]) : 17321;
    await runHttpServer(dispatcher, Number.isFinite(port) ? port : 17321);
    return;
  }

  if (cmd === 'tui') {
    await runTui(dispatcher);
    return;
  }

  console.log(
    [
      `Doc Inspector CLI (v${APP_VERSION})`,
      'Usage:',
      '  doc-inspector tui                           Launch terminal TUI reader (Claude Code / Codex / Kimi companion)',
      '  doc-inspector web [--port 17321]            Launch local browser view on 127.0.0.1',
      '  doc-inspector notify <source> [ready|idle]  Agent completion hook callback',
      '  doc-inspector setup [--apply]               Generate Claude / Codex / Kimi / Trae integration bundles',
    ].join('\n'),
  );
}

const isDirectEntry =
  Boolean(process.argv[1]) &&
  (() => {
    try {
      return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
    } catch {
      return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
    }
  })();

if (isDirectEntry) {
  main().catch((err) => {
    console.error('[doc-inspector cli] error:', err);
    process.exit(1);
  });
}
