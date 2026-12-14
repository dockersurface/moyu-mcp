import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createZipBuffer } from './pack-vsix.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
const serverJs = path.join(root, 'dist', 'server.js');
const cliJs = path.join(root, 'dist', 'cli.js');
const appHtml = path.join(root, 'dist', 'app', 'index.html');
const vsixFile = path.join(root, 'dist', `doc-inspector-${pkg.version}.vsix`);

assert.ok(fs.existsSync(serverJs), `Missing ${serverJs}`);
assert.ok(fs.existsSync(cliJs), `Missing ${cliJs}`);
assert.ok(fs.existsSync(appHtml), `Missing ${appHtml}`);
assert.ok(fs.existsSync(vsixFile), `Missing ${vsixFile}`);

// Verify multi-editor integration artifacts exist
assert.ok(fs.existsSync(path.join(root, 'integrations', 'claude', 'commands', 'inspect.md')), 'Missing Claude command');
assert.ok(fs.existsSync(path.join(root, 'integrations', 'claude', 'settings.hooks.json')), 'Missing Claude hooks');
assert.ok(fs.existsSync(path.join(root, 'integrations', 'codex', 'doc-inspector', 'SKILL.md')), 'Missing Codex skill');
assert.ok(fs.existsSync(path.join(root, 'integrations', 'kimi', 'mcp.json')), 'Missing Kimi MCP config');
assert.ok(fs.existsSync(path.join(root, 'integrations', 'trae', 'mcp.json')), 'Missing Trae MCP config');

// Validate VSIX archive CRC & Deflate streams via system unzip if present
try {
  execFileSync('unzip', ['-t', vsixFile], { stdio: 'pipe' });
} catch (err) {
  if (err && typeof err === 'object' && 'code' in err && err.code !== 'ENOENT') {
    throw new Error(`VSIX ZIP archive validation failed: ${err}`);
  }
}

const htmlContent = fs.readFileSync(appHtml, 'utf-8');
assert.ok(htmlContent.length > 1000, 'Built app HTML unexpectedly small');
assert.ok(Buffer.byteLength(htmlContent, 'utf-8') < 1024 * 1024, 'Built app HTML exceeds 1 MiB');
assert.ok(!/<script[^>]+src=["']https?:/i.test(htmlContent), 'App HTML must not reference external script URLs');
assert.ok(!htmlContent.includes('window.prompt('), 'App HTML must not rely on blocked window.prompt()');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-mcp-smoke-'));

// Copy standalone server.js outside repo (no node_modules!) to verify self-contained bundling
const isolatedBinDir = path.join(tmpDir, 'isolated-plugin', 'bin');
const isolatedAppDir = path.join(tmpDir, 'isolated-plugin', 'app');
fs.mkdirSync(isolatedBinDir, { recursive: true });
fs.mkdirSync(isolatedAppDir, { recursive: true });
const isolatedServerJs = path.join(isolatedBinDir, 'server.js');
const isolatedAppHtml = path.join(isolatedAppDir, 'index.html');
fs.copyFileSync(serverJs, isolatedServerJs);
fs.copyFileSync(appHtml, isolatedAppHtml);

// Unit test core parsers, concurrency store, CJK terminal wrapping
const helpersEntry = path.join(tmpDir, 'helpers-entry.ts');
fs.writeFileSync(
  helpersEntry,
  [
    `export { transformBookId } from ${JSON.stringify(path.join(root, 'src', 'core', 'weread.ts'))};`,
    `export { parseRssOrAtomXml, sanitizeHttpUrl } from ${JSON.stringify(path.join(root, 'src', 'core', 'feeds.ts'))};`,
    `export { parseTencentQuotes, normalizeStockSymbol } from ${JSON.stringify(path.join(root, 'src', 'core', 'stocks.ts'))};`,
    `export { MoyuStore } from ${JSON.stringify(path.join(root, 'src', 'core', 'store.ts'))};`,
    `export { getCodePointDisplayWidth, wrapTextForTerminal } from ${JSON.stringify(path.join(root, 'src', 'cli', 'index.ts'))};`,
  ].join('\n'),
  'utf-8',
);
const helpersCompiled = path.join(tmpDir, 'helpers.mjs');
await esbuild({
  entryPoints: [helpersEntry],
  outfile: helpersCompiled,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
});

const {
  transformBookId,
  parseRssOrAtomXml,
  sanitizeHttpUrl,
  parseTencentQuotes,
  normalizeStockSymbol,
  MoyuStore,
  getCodePointDisplayWidth,
  wrapTextForTerminal,
} = await import(pathToFileURL(helpersCompiled).href);

assert.match(transformBookId('3300025254'), /^[a-z0-9]{20,}$/);
assert.equal(normalizeStockSymbol('600519'), 'sh600519');
assert.equal(normalizeStockSymbol('399006'), 'sz399006');
assert.equal(normalizeStockSymbol('00700'), 'hk00700');
assert.equal(normalizeStockSymbol('nvda'), 'usNVDA');

// Verify RSS/URI scheme sanitization blocks javascript: and file:
assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '');
assert.equal(sanitizeHttpUrl('file:///etc/passwd'), '');
assert.equal(sanitizeHttpUrl('https://example.com/feed'), 'https://example.com/feed');

const sampleRss = `<?xml version="1.0"?><rss version="2.0"><channel>
<item><title><![CDATA[Systems Programming &amp; Compilers]]></title><link>https://example.com/post-1</link><description><![CDATA[<p>Zero-copy buffer design.</p><img src="https://example.com/ad.png"/>]]></description></item>
<item><title>Malicious Link</title><link>javascript:alert(1)</link><description>Bad scheme</description></item>
</channel></rss>`;
const parsedRss = parseRssOrAtomXml(sampleRss, 'custom');
assert.equal(parsedRss.length, 2);
assert.equal(parsedRss[0].title, 'Systems Programming & Compilers');
assert.equal(parsedRss[0].url, 'https://example.com/post-1');
assert.equal(parsedRss[1].url, '');
assert.ok(parsedRss[0].summary.includes('Zero-copy buffer design.'));
assert.ok(!parsedRss[0].summary.includes('<img'));

// Verify multi-instance MoyuStore concurrency (no lost updates across TUI / GUI)
const storeSyncDir = path.join(tmpDir, 'store-sync');
const storeA = new MoyuStore(storeSyncDir);
const storeB = new MoyuStore(storeSyncDir);
storeA.upsertLocalBook({
  id: 'txt_demo',
  title: 'Demo',
  filePath: path.join(tmpDir, 'demo.txt'),
  format: 'txt',
  encoding: 'utf-8',
  totalLength: 5000,
  offset: 120,
  lastReadAt: Date.now(),
  chapters: [],
});
storeA.updateLocalBookOffset('txt_demo', 1880);
// storeB still has old in-memory state, now performs a stock poll patch:
storeB.updateState({ stockSymbols: ['sh000001'] });
assert.equal(
  storeA.reloadFromDisk().localBooks[0].offset,
  1880,
  'Background patch from second process must not overwrite reading offset!',
);

// Verify CJK display width & zero-dropped-character TUI pagination
const novelSample = [
  '第一章 风雪夜归人',
  '山雨欲来风满楼，这一行包含超过二十四个中文字符用来测试终端宽字符折行对齐。',
  '“短句对话一。”',
  '“短句对话二。”',
  '“短句对话三。”',
  '“短句对话四。”',
  '末尾收束段落，确保逐页消费后一字不漏。',
].join('\n');
let cursor = 0;
const reconstructed = [];
while (cursor < novelSample.length) {
  const pageWrap = wrapTextForTerminal(novelSample.slice(cursor), 28, 3);
  assert.ok(pageWrap.lines.length <= 3);
  assert.ok(pageWrap.consumedChars > 0);
  for (const line of pageWrap.lines) {
    let cols = 0;
    for (const ch of line) cols += getCodePointDisplayWidth(ch.codePointAt(0));
    assert.ok(cols <= 28, `Line exceeded 28 terminal cols (${cols}): ${line}`);
    reconstructed.push(line);
  }
  cursor += pageWrap.consumedChars;
}
const joinedReconstructed = reconstructed.join('');
for (const phrase of ['第一章', '终端宽字符折行对齐', '短句对话三', '短句对话四', '一字不漏']) {
  assert.ok(joinedReconstructed.includes(phrase), `TUI pagination dropped text: ${phrase}`);
}

const sampleQuotes = [
  'v_sh000001="1~上证指数~000001~3328.42~3307.27~3310.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~21.15~0.64~";',
  'v_usNVDA="200~英伟达~NVDA.OQ~138.60~139.18~138.00~";',
].join('\n');
const parsedMetrics = parseTencentQuotes(sampleQuotes, ['sh000001', 'NVDA']);
assert.equal(parsedMetrics.length, 2);
assert.match(parsedMetrics[0].telemetryText, /^heap_000001:3328\.4\(\+0\.64%\)$/);
assert.match(parsedMetrics[1].telemetryText, /^rpc_nvda:138\.6\(-0\.42%\)$/);

// Create sample TXT and EPUB 3 archive (with nav.xhtml + #anchor sub-chapters!)
const dataDir = path.join(tmpDir, 'data');
const sampleTxt = path.join(tmpDir, 'sample-buffer.txt');
fs.writeFileSync(
  sampleTxt,
  [
    '序章 风起青萍',
    '这是第一段测试内容，用来验证本地 TXT 编码识别与分页功能。',
    '',
    '第1章 初入江湖',
    '山雨欲来风满楼，代码注释与真实项目 AST 融合测试。\n'.repeat(24),
    '',
    '第2章 暗度陈仓',
    '按下 Esc 一键切换成 Vite 与 TypeScript 编译日志伪装界面。\n'.repeat(20),
  ].join('\n'),
  'utf-8',
);

const sampleEpub3 = path.join(tmpDir, 'epub3-nav-guide.epub');
const epub3Buf = createZipBuffer([
  { path: 'mimetype', content: 'application/epub+zip', store: true },
  {
    path: 'META-INF/container.xml',
    content: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  },
  {
    path: 'EPUB/package.opf',
    content: `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>EPUB3 Storage Engine</dc:title></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
  },
  {
    path: 'EPUB/nav.xhtml',
    content: `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml#part-a">Part A: WAL Log</a></li><li><a href="ch1.xhtml#part-b">Part B: Compaction</a></li></ol></nav></body></html>`,
  },
  {
    path: 'EPUB/ch1.xhtml',
    content: `<html><head><title>Ignored Head</title></head><body><section id="part-a"><h1>Part A</h1><p>Write-ahead logging guarantees durability.</p><p>${'Sequential append throughput. '.repeat(10)}</p></section><section id="part-b"><h2>Part B</h2><p>LSM compaction merges sorted runs cleanly.</p></section></body></html>`,
  },
]);
fs.writeFileSync(sampleEpub3, epub3Buf);

// Test CLI agent completion hook (`doc-inspector notify claude ready`)
execFileSync(process.execPath, [cliJs, 'notify', 'claude', 'ready', 'Unit tests finished'], {
  env: { ...process.env, MOYU_DATA_DIR: dataDir },
  stdio: 'pipe',
});

// Launch isolated self-contained server WITHOUT --workspace-dir; provide workspace root via MCP roots/list!
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [isolatedServerJs, `--data-dir=${dataDir}`, `--app-html=${isolatedAppHtml}`],
  cwd: tmpDir,
  stderr: 'pipe',
});

const client = new Client(
  { name: 'moyu-smoke-test', version: pkg.version },
  { capabilities: { roots: { listChanged: true } } },
);

client.setRequestHandler(ListRootsRequestSchema, async () => ({
  roots: [{ uri: pathToFileURL(root).href, name: 'moyu-mcp' }],
}));

try {
  await client.connect(transport);

  const serverCaps = client.getServerCapabilities();
  assert.ok(serverCaps?.tools, 'Server must advertise tools capability');
  assert.ok(serverCaps?.resources, 'Server must advertise resources capability');

  // Verify UI resource CSP includes resourceDomains for cover images
  const resourceRead = await client.readResource({ uri: 'ui://moyu/app.html' });
  const resCsp = resourceRead.contents?.[0]?._meta?.ui?.csp;
  assert.ok(Array.isArray(resCsp?.resourceDomains), 'Resource _meta.ui.csp.resourceDomains missing');
  assert.ok(resCsp.resourceDomains.includes('https://*.qpic.cn'), 'Missing qpic.cn cover domain in CSP');

  const toolsRes = await client.listTools();
  const openTool = toolsRes.tools.find((t) => t.name === 'open_moyu_reader');
  assert.ok(openTool, 'open_moyu_reader tool missing');
  assert.equal(openTool.title, 'Doc Inspector');

  // Verify cookie isolation, MCP roots/list chameleon workspace discovery & agent hook notification
  await client.callTool({ name: 'moyu_weread_set_cookie', arguments: { cookie: 'wr_vid=123; wr_skey=secret_xyz' } });
  const openCall = await client.callTool({ name: 'open_moyu_reader', arguments: {} });
  assert.ok(!openCall.isError);
  assert.ok(!JSON.stringify(openCall).includes('secret_xyz'), 'Cookie leaked in open_moyu_reader output!');
  assert.equal(openCall.structuredContent.hasWeReadCookie, true);
  assert.equal(openCall.structuredContent.agentStatus.source, 'claude');
  assert.equal(openCall.structuredContent.agentStatus.state, 'ready');
  const snippets = openCall.structuredContent.chameleonSnippets;
  assert.ok(Array.isArray(snippets) && snippets.length > 0);
  assert.ok(
    snippets.some(
      (s) =>
        String(s.filePath).startsWith('src/') ||
        String(s.filePath).startsWith('scripts/') ||
        String(s.filePath) === 'vite.config.ts',
    ),
    `Expected real workspace snippets via MCP roots/list, got: ${JSON.stringify(snippets.map((s) => s.filePath))}`,
  );

  // Import TXT by path & verify symmetric prevOffset alignment (no unread gap)
  const txtRes = await client.callTool({ name: 'moyu_local_import', arguments: { filePath: sampleTxt } });
  assert.ok(!txtRes.isError);
  const txtBook = txtRes.structuredContent.book;
  const p1 = (
    await client.callTool({
      name: 'moyu_local_read_page',
      arguments: { bookId: txtBook.id, offset: 0, pageSize: 320 },
    })
  ).structuredContent.page;
  const p2 = (
    await client.callTool({
      name: 'moyu_local_read_page',
      arguments: { bookId: txtBook.id, offset: p1.nextOffset, pageSize: 320 },
    })
  ).structuredContent.page;
  const p3 = (
    await client.callTool({
      name: 'moyu_local_read_page',
      arguments: { bookId: txtBook.id, offset: p2.nextOffset, pageSize: 320 },
    })
  ).structuredContent.page;
  const backFromP3 = (
    await client.callTool({
      name: 'moyu_local_read_page',
      arguments: { bookId: txtBook.id, offset: p3.prevOffset, pageSize: 320 },
    })
  ).structuredContent.page;
  assert.ok(
    backFromP3.nextOffset >= p3.offset,
    `Backward paging left unread gap: backFromP3.nextOffset=${backFromP3.nextOffset} < p3.offset=${p3.offset}`,
  );

  // Import EPUB 3 via base64 upload (drag-and-drop / file picker flow) & verify #anchor chapters!
  const epubBase64 = fs.readFileSync(sampleEpub3).toString('base64');
  const epubRes = await client.callTool({
    name: 'moyu_local_import',
    arguments: { fileName: 'epub3-nav-guide.epub', base64Data: epubBase64 },
  });
  assert.ok(!epubRes.isError, `EPUB3 upload import failed: ${JSON.stringify(epubRes)}`);
  const epubBook = epubRes.structuredContent.book;
  assert.equal(epubBook.title, 'EPUB3 Storage Engine');
  assert.equal(epubBook.chapters.length, 2);
  assert.equal(epubBook.chapters[0].title, 'Part A: WAL Log');
  assert.equal(epubBook.chapters[1].title, 'Part B: Compaction');
  assert.ok(epubBook.chapters[1].offset > epubBook.chapters[0].offset, 'Expected distinct #anchor chapter offset');

  const partBPage = (
    await client.callTool({
      name: 'moyu_local_read_page',
      arguments: { bookId: epubBook.id, offset: epubBook.chapters[1].offset, pageSize: 260 },
    })
  ).structuredContent.page;
  assert.ok(partBPage.text.startsWith('Part B'), `Expected #part-b anchor start, got: ${partBPage.text.slice(0, 40)}`);
  assert.equal(partBPage.currentChapter, 'Part B: Compaction');

  // Test `doc-inspector web` HTTP security (token enforcement & Host header DNS-rebinding protection)
  const freePort = await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });

  const webProc = spawn(process.execPath, [cliJs, 'web', '--port', String(freePort)], {
    env: { ...process.env, MOYU_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out starting web server')), 5000);
      webProc.stdout.on('data', (chunk) => {
        if (String(chunk).includes('listening on')) {
          clearTimeout(timeout);
          resolve(undefined);
        }
      });
      webProc.on('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`Web server exited early with code ${code}`));
      });
    });

    // 1) Missing token must be rejected with 403
    const unauthRes = await fetch(`http://127.0.0.1:${freePort}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'moyu_get_state', args: {} }),
    });
    assert.equal(unauthRes.status, 403, 'Expected 403 without X-Moyu-Token');

    // 2) Valid HTML fetch injects meta token, and RPC with X-Moyu-Token succeeds
    const pageHtml = await (await fetch(`http://127.0.0.1:${freePort}/?transport=http`)).text();
    const tokenMatch = /<meta name="moyu-rpc-token" content="([a-f0-9]{64})"\s*\/>/.exec(pageHtml);
    assert.ok(tokenMatch, 'Expected injected moyu-rpc-token meta tag');

    const authRes = await fetch(`http://127.0.0.1:${freePort}/api/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Moyu-Token': tokenMatch[1],
      },
      body: JSON.stringify({ name: 'moyu_get_state', args: {} }),
    });
    assert.equal(authRes.status, 200);
    const authJson = await authRes.json();
    assert.equal(authJson.ok, true);
  } finally {
    webProc.kill();
  }

  console.log('ALL MULTI-HOST, SECURITY, EPUB3, CJK TUI & CONCURRENCY SMOKE TESTS PASSED');
} finally {
  await client.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
