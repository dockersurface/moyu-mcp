import type {
  AgentHookStatus,
  AutoMaskMode,
  ChameleonSnippet,
  FeedItem,
  FeedSourceId,
  LocalBookMeta,
  LocalTxtPageResult,
  MoyuState,
  ReaderTab,
  StealthFilter,
  StockMetric,
  TextMaskMode,
  WeReadBookNotesResult,
  WeReadBookSummary,
} from '../core/types';
import { createHostBridge } from './bridge';

const bridge = createHostBridge();

let state: MoyuState | null = null;
let hasCookie = false;
let agentStatus: AgentHookStatus = { source: 'idle', state: 'idle', message: '', updatedAt: 0 };
let chameleonSnippets: ChameleonSnippet[] = [];

let manualBossLocked = false;
let autoBossTriggered = false;
let idleBossTriggered = false;
let autoDimTriggered = false;
let leaveTimer: number | undefined;
let lastActivityAt = Date.now();
let bossLinesHistory: string[] = [];

let iframeLoadedUrl = '';
let currentPage: LocalTxtPageResult | null = null;
let currentNotesBook: WeReadBookSummary | null = null;
let currentNotesData: WeReadBookNotesResult | null = null;
let currentNotesMarkdown = '';
let currentFeedItem: FeedItem | null = null;
let toastTimer: number | undefined;

const el = {
  shell: document.getElementById('app')!,
  tabs: Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn')),
  panels: {
    weread: document.getElementById('panel-weread')!,
    shelf: document.getElementById('panel-shelf')!,
    local: document.getElementById('panel-local')!,
    feeds: document.getElementById('panel-feeds')!,
  },
  subbars: {
    weread: document.getElementById('subbar-weread')!,
    shelf: document.getElementById('subbar-shelf')!,
    local: document.getElementById('subbar-local')!,
    feeds: document.getElementById('subbar-feeds')!,
  },
  globalCfg: document.getElementById('global-cfg')!,
  stockSymbolsInput: document.getElementById('stock-symbols-input') as HTMLInputElement,
  btnStocksRefresh: document.getElementById('btn-stocks-refresh') as HTMLButtonElement,
  btnStocksToggle: document.getElementById('btn-stocks-toggle') as HTMLButtonElement,
  btnIdleCycle: document.getElementById('btn-idle-cycle') as HTMLButtonElement,

  btnCycleTextMask: document.getElementById('btn-cycle-textmask') as HTMLButtonElement,
  btnCycleFilter: document.getElementById('btn-cycle-filter') as HTMLButtonElement,
  btnCycleAutoMask: document.getElementById('btn-cycle-automask') as HTMLButtonElement,
  btnToggleToolbar: document.getElementById('btn-toggle-toolbar') as HTMLButtonElement,
  btnBoss: document.getElementById('btn-boss') as HTMLButtonElement,
  btnBossResume: document.getElementById('btn-boss-resume') as HTMLButtonElement,
  bossOverlay: document.getElementById('boss-overlay')!,
  bossLog: document.getElementById('boss-log')!,
  toast: document.getElementById('toast')!,

  // Tab 1: Remote View
  btnWrShelf: document.getElementById('btn-wr-shelf') as HTMLButtonElement,
  btnWrHome: document.getElementById('btn-wr-home') as HTMLButtonElement,
  btnWrReload: document.getElementById('btn-wr-reload') as HTMLButtonElement,
  btnWrExternal: document.getElementById('btn-wr-external') as HTMLButtonElement,
  wrUrlInput: document.getElementById('wr-url-input') as HTMLInputElement,
  btnWrGo: document.getElementById('btn-wr-go') as HTMLButtonElement,
  btnWrBookmark: document.getElementById('btn-wr-bookmark') as HTMLButtonElement,
  wrPinRow: document.getElementById('wr-pin-row')!,
  wrPinTitle: document.getElementById('wr-pin-title') as HTMLInputElement,
  btnWrPinSave: document.getElementById('btn-wr-pin-save') as HTMLButtonElement,
  btnWrPinCancel: document.getElementById('btn-wr-pin-cancel') as HTMLButtonElement,
  wrOpacityRange: document.getElementById('wr-opacity-range') as HTMLInputElement,
  wrOpacityVal: document.getElementById('wr-opacity-val')!,
  wrBookmarks: document.getElementById('wr-bookmarks')!,
  wereadFrame: document.getElementById('weread-frame') as HTMLIFrameElement,

  // Tab 2: Index & Annotations
  btnShelfSync: document.getElementById('btn-shelf-sync') as HTMLButtonElement,
  btnCookieToggle: document.getElementById('btn-cookie-toggle') as HTMLButtonElement,
  btnToggleCovers: document.getElementById('btn-toggle-covers') as HTMLButtonElement,
  shelfSearch: document.getElementById('shelf-search') as HTMLInputElement,
  cookiePanel: document.getElementById('cookie-panel')!,
  cookieInput: document.getElementById('cookie-input') as HTMLInputElement,
  btnCookieSave: document.getElementById('btn-cookie-save') as HTMLButtonElement,
  btnCookieClear: document.getElementById('btn-cookie-clear') as HTMLButtonElement,
  shelfList: document.getElementById('shelf-list')!,
  notesView: document.getElementById('notes-view')!,
  notesTitle: document.getElementById('notes-title')!,
  notesContent: document.getElementById('notes-content')!,
  btnNotesBack: document.getElementById('btn-notes-back') as HTMLButtonElement,
  btnNotesCopy: document.getElementById('btn-notes-copy') as HTMLButtonElement,

  // Tab 3: Local Buffer
  localPathInput: document.getElementById('local-path-input') as HTMLInputElement,
  btnLocalImport: document.getElementById('btn-local-import') as HTMLButtonElement,
  btnLocalBrowse: document.getElementById('btn-local-browse') as HTMLButtonElement,
  localFilePicker: document.getElementById('local-file-picker') as HTMLInputElement,
  localBookSelect: document.getElementById('local-book-select') as HTMLSelectElement,
  localChapterSelect: document.getElementById('local-chapter-select') as HTMLSelectElement,
  btnFontDec: document.getElementById('btn-font-dec') as HTMLButtonElement,
  btnFontInc: document.getElementById('btn-font-inc') as HTMLButtonElement,
  btnLocalDel: document.getElementById('btn-local-del') as HTMLButtonElement,
  localReaderBody: document.getElementById('local-reader-body')!,
  localStatusMeta: document.getElementById('local-status-meta')!,
  localJumpBox: document.getElementById('local-jump-box')!,
  localJumpInput: document.getElementById('local-jump-input') as HTMLInputElement,
  btnLocalJumpGo: document.getElementById('btn-local-jump-go') as HTMLButtonElement,
  localProgress: document.getElementById('local-progress') as HTMLButtonElement,
  btnLocalPrev: document.getElementById('btn-local-prev') as HTMLButtonElement,
  btnLocalNext: document.getElementById('btn-local-next') as HTMLButtonElement,

  // Tab 4: Stream Feeds
  feedSrcBtns: Array.from(document.querySelectorAll<HTMLButtonElement>('.feed-src-btn')),
  btnFeedsRefresh: document.getElementById('btn-feeds-refresh') as HTMLButtonElement,
  feedsSearch: document.getElementById('feeds-search') as HTMLInputElement,
  customFeedRow: document.getElementById('custom-feed-row')!,
  customFeedInput: document.getElementById('custom-feed-input') as HTMLInputElement,
  btnCustomFeedGo: document.getElementById('btn-custom-feed-go') as HTMLButtonElement,
  feedsList: document.getElementById('feeds-list')!,
  feedDetail: document.getElementById('feed-detail')!,
  feedDetailTitle: document.getElementById('feed-detail-title')!,
  feedDetailContent: document.getElementById('feed-detail-content')!,
  btnFeedBack: document.getElementById('btn-feed-back') as HTMLButtonElement,
  btnFeedExt: document.getElementById('btn-feed-ext') as HTMLButtonElement,

  // Bottom Telemetry & Hook Bar
  telemetryBar: document.getElementById('telemetry-bar')!,
  telemetryMetrics: document.getElementById('telemetry-metrics')!,
  agentHookPill: document.getElementById('agent-hook-pill') as HTMLButtonElement,
};

function recordActivity(): void {
  lastActivityAt = Date.now();
  if (idleBossTriggered && !manualBossLocked) {
    idleBossTriggered = false;
    syncMaskPresentation();
  }
}

function showToast(msg: string, isError = false): void {
  el.toast.textContent = msg;
  el.toast.classList.toggle('error', isError);
  el.toast.classList.remove('hidden');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.toast.classList.add('hidden');
  }, 2500);
}

function formatClock(msEpoch: number): string {
  const d = new Date(msEpoch);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function renderBossDom(): void {
  const now = Date.now();
  el.bossLog.textContent = `${bossLinesHistory.join('\n')}\n[${formatClock(now)}] wait  watching workspace for changes... `;
  const cursor = document.createElement('span');
  cursor.className = 'blink';
  cursor.textContent = '_';
  el.bossLog.appendChild(cursor);
}

function refreshBossLog(): void {
  const now = Date.now();
  const sampleFile = chameleonSnippets[0]?.filePath ?? 'src/core/store.ts';
  bossLinesHistory = [
    `[${formatClock(now - 2410)}] info  tsserver: project graph updated (54 files, incremental)`,
    `[${formatClock(now - 1930)}] info  vite: hmr boundary verified for ${sampleFile}`,
    `[${formatClock(now - 1380)}] pass  src/core/store.spec.ts (10 assertions, 17ms)`,
    `[${formatClock(now - 940)}] pass  src/core/protocol.spec.ts (16 assertions, 29ms)`,
    `[${formatClock(now - 460)}] info  esbuild: dist/server.js -> 198.4 kB (41ms)`,
    `[${formatClock(now - 120)}] ok    typecheck complete: 0 errors, 0 warnings.`,
  ];
  renderBossDom();
}

function appendLiveBossTick(): void {
  if (!isBossVisible()) return;
  const now = Date.now();
  const filePool =
    chameleonSnippets.length > 0
      ? chameleonSnippets.map((s) => s.filePath)
      : ['src/core/dispatcher.ts', 'src/core/epub.ts', 'src/app/bridge.ts'];
  const picked = filePool[Math.floor(now / 1000) % filePool.length];
  const ms = 8 + (now % 27);
  bossLinesHistory.push(`[${formatClock(now)}] ok    incremental check ${picked} (${ms}ms, 0 diagnostics)`);
  if (bossLinesHistory.length > 13) {
    bossLinesHistory = bossLinesHistory.slice(-13);
  }
  renderBossDom();
}

function isBossVisible(): boolean {
  return manualBossLocked || autoBossTriggered || idleBossTriggered;
}

function syncMaskPresentation(): void {
  const wasHidden = el.bossOverlay.classList.contains('hidden');
  const showBoss = isBossVisible();
  if (showBoss && wasHidden) {
    refreshBossLog();
  }
  el.bossOverlay.classList.toggle('hidden', !showBoss);
  el.bossOverlay.setAttribute('aria-hidden', String(!showBoss));
  el.shell.classList.toggle('auto-dimmed', !showBoss && autoDimTriggered);
  el.btnBoss.classList.toggle('active', manualBossLocked);
}

function toggleManualBoss(force?: boolean): void {
  recordActivity();
  if (typeof force === 'boolean') {
    manualBossLocked = force;
    if (!force) {
      autoBossTriggered = false;
      idleBossTriggered = false;
      autoDimTriggered = false;
    }
  } else if (isBossVisible()) {
    manualBossLocked = false;
    autoBossTriggered = false;
    idleBossTriggered = false;
    autoDimTriggered = false;
  } else {
    manualBossLocked = true;
  }
  syncMaskPresentation();
}

function handlePointerLeave(): void {
  if (leaveTimer) window.clearTimeout(leaveTimer);
  leaveTimer = window.setTimeout(() => {
    if (!state || manualBossLocked) return;
    const mode = state.stealth.autoMask;
    if (mode === 'boss') {
      autoBossTriggered = true;
      autoDimTriggered = false;
      syncMaskPresentation();
    } else if (mode === 'dim') {
      autoDimTriggered = true;
      autoBossTriggered = false;
      syncMaskPresentation();
    }
  }, 110);
}

function handlePointerEnter(): void {
  recordActivity();
  if (leaveTimer) {
    window.clearTimeout(leaveTimer);
    leaveTimer = undefined;
  }
  if (autoBossTriggered || autoDimTriggered) {
    autoBossTriggered = false;
    autoDimTriggered = false;
    syncMaskPresentation();
  }
}

function formatFilterLabel(filter: StealthFilter): string {
  if (filter === 'dark') return 'FLT:DIM';
  if (filter === 'gray') return 'FLT:MONO';
  return 'FLT:RAW';
}

function formatAutoMaskLabel(mode: AutoMaskMode): string {
  if (mode === 'boss') return 'AUTO:LOG';
  if (mode === 'dim') return 'AUTO:DIM';
  return 'AUTO:OFF';
}

function formatTextMaskLabel(mode: TextMaskMode): string {
  if (mode === 'comment') return 'FMT://';
  if (mode === 'chameleon') return 'FMT:AST';
  if (mode === 'diff') return 'FMT:DIFF';
  if (mode === 'log') return 'FMT:LOG';
  return 'FMT:RAW';
}

function formatIdleLabel(sec: number): string {
  return sec <= 0 ? 'Idle:Off' : `Idle:${sec}s`;
}

function splitReadableLines(raw: string, targetLen = 38): string[][] {
  const paragraphs = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const breakChars = new Set(['。', '！', '？', '；', '，', '、', '：', '”', '）', '.', '!', '?', ';', ',', ' ']);

  return paragraphs.map((para) => {
    if (para.length <= targetLen + 6) return [para];
    const lines: string[] = [];
    let cursor = 0;
    while (cursor < para.length) {
      const remaining = para.length - cursor;
      if (remaining <= targetLen + 6) {
        lines.push(para.slice(cursor));
        break;
      }
      let cut = cursor + targetLen;
      const minCut = cursor + Math.floor(targetLen * 0.6);
      const maxCut = Math.min(para.length - 1, cursor + targetLen + 8);
      let foundBreak = -1;
      for (let i = maxCut; i >= minCut; i -= 1) {
        if (breakChars.has(para[i])) {
          foundBreak = i + 1;
          break;
        }
      }
      if (foundBreak > cursor) {
        cut = foundBreak;
      }
      lines.push(para.slice(cursor, cut).trim());
      cursor = cut;
    }
    return lines.filter((l) => l.length > 0);
  });
}

function makeCodeLine(lineNo: number, prefix: string, text: string, isSyntax = false): HTMLElement {
  const row = document.createElement('div');
  row.className = isSyntax ? 'code-line syntax' : 'code-line';

  const gutter = document.createElement('span');
  gutter.className = 'code-gutter';
  gutter.textContent = String(lineNo);

  const pre = document.createElement('span');
  pre.className = 'code-prefix';
  pre.textContent = prefix;

  const body = document.createElement('span');
  body.className = 'code-text';
  body.textContent = text;

  row.append(gutter, pre, body);
  return row;
}

function buildCodeBufferElement(
  paragraphs: string[][],
  baseLine: number,
  headerComment: string,
  seedOffset = 0,
): HTMLElement {
  const container = document.createElement('div');
  container.className = 'code-buffer';

  let ln = baseLine;
  const fnIdx = ((Math.floor(seedOffset / 350) % 89) + 10).toString(10);

  container.appendChild(makeCodeLine(ln++, '', `// ${headerComment}`, true));
  container.appendChild(
    makeCodeLine(ln++, '', `export function inspectBuffer_${fnIdx}(ctx: Readonly<SegmentContext>): number {`, true),
  );

  let paraCounter = 0;
  for (const lines of paragraphs) {
    for (const line of lines) {
      container.appendChild(makeCodeLine(ln++, '  // ', line, false));
    }
    paraCounter += 1;
    if (paraCounter < paragraphs.length && paraCounter % 3 === 0) {
      container.appendChild(
        makeCodeLine(ln++, '  ', `const _step_${paraCounter} = ctx.checkpoint(${seedOffset + paraCounter * 64});`, true),
      );
    }
  }

  container.appendChild(makeCodeLine(ln++, '  ', `return ctx.cursor;`, true));
  container.appendChild(makeCodeLine(ln, '', '}', true));
  return container;
}

function buildChameleonBufferElement(
  paragraphs: string[][],
  seedOffset = 0,
): { element: HTMLElement; fileLabel: string } {
  const container = document.createElement('div');
  container.className = 'code-buffer';

  const pool =
    chameleonSnippets.length > 0
      ? chameleonSnippets
      : [
          {
            filePath: 'src/core/dispatcher.ts',
            startLine: 24,
            lines: [
              'export async function dispatchFrame(req: Readonly<RpcEnvelope>): Promise<RpcResult> {',
              '  const started = performance.now();',
              '  const guard = acquireLease(req.channelId);',
              '  try {',
              '    return await guard.execute(req.payload);',
              '  } finally {',
              '    guard.release(performance.now() - started);',
              '  }',
              '}',
            ],
          },
        ];

  const primary = pool[Math.abs(Math.floor(seedOffset / 250)) % pool.length];
  let ln = primary.startLine;

  // Lead with 2 real code lines from the workspace file
  const headReal = primary.lines.slice(0, 2);
  for (const codeLine of headReal) {
    container.appendChild(makeCodeLine(ln++, '', codeLine, true));
  }

  let codeCursor = 2;
  let snippetIdx = (Math.abs(Math.floor(seedOffset / 250)) + 1) % pool.length;

  paragraphs.forEach((lines) => {
    container.appendChild(makeCodeLine(ln++, '', '  /**', true));
    for (const line of lines) {
      container.appendChild(makeCodeLine(ln++, '   * ', line, false));
    }
    container.appendChild(makeCodeLine(ln++, '', '   */', true));

    // Interleave 2-3 authentic workspace code lines after each JSDoc block
    let sourceLines = primary.lines.slice(codeCursor, codeCursor + 3);
    codeCursor += 3;
    if (sourceLines.length === 0) {
      const nextSnippet = pool[snippetIdx % pool.length];
      snippetIdx += 1;
      sourceLines = nextSnippet.lines.slice(0, 3);
    }
    for (const realLine of sourceLines) {
      container.appendChild(makeCodeLine(ln++, '', realLine, true));
    }
  });

  return {
    element: container,
    fileLabel: `${primary.filePath} · Ln ${primary.startLine}, Col 1`,
  };
}

function buildDiffBufferElement(paragraphs: string[][], baseLine: number, fileTarget: string): HTMLElement {
  const container = document.createElement('div');
  container.className = 'diff-buffer';

  const flatLines = paragraphs.flat();
  const header = document.createElement('div');
  header.className = 'diff-header';
  header.textContent = `diff --git a/${fileTarget} b/${fileTarget}\n@@ -${baseLine},${Math.max(3, Math.floor(flatLines.length / 3))} +${baseLine},${flatLines.length} @@`;
  header.style.whiteSpace = 'pre-wrap';
  container.appendChild(header);

  let oldLn = baseLine;
  let newLn = baseLine;

  paragraphs.forEach((lines, pIdx) => {
    if (pIdx % 2 === 0) {
      const delRow = document.createElement('div');
      delRow.className = 'diff-line del';
      const o = document.createElement('span');
      o.className = 'diff-ln';
      o.textContent = String(oldLn++);
      const n = document.createElement('span');
      n.className = 'diff-ln';
      n.textContent = '';
      const s = document.createElement('span');
      s.className = 'diff-sign';
      s.textContent = '-';
      const t = document.createElement('span');
      t.className = 'diff-text';
      t.textContent = `  // legacy segment guard #${baseLine + pIdx} (deprecated)`;
      delRow.append(o, n, s, t);
      container.appendChild(delRow);
    }

    for (const line of lines) {
      const addRow = document.createElement('div');
      addRow.className = 'diff-line add';
      const o = document.createElement('span');
      o.className = 'diff-ln';
      o.textContent = '';
      const n = document.createElement('span');
      n.className = 'diff-ln';
      n.textContent = String(newLn++);
      const s = document.createElement('span');
      s.className = 'diff-sign';
      s.textContent = '+';
      const t = document.createElement('span');
      t.className = 'diff-text';
      t.textContent = `  // ${line}`;
      addRow.append(o, n, s, t);
      container.appendChild(addRow);
    }
  });

  return container;
}

function buildLogBufferElement(paragraphs: string[][], seedOffset = 0): HTMLElement {
  const container = document.createElement('div');
  container.className = 'log-buffer';

  const baseEpoch = Date.now() - 18000;
  const levels = ['trace', 'debug', 'trace', 'info'];
  const scopes = ['buf:io', 'parser', 'stream', 'cache'];
  let idx = 0;

  for (const lines of paragraphs) {
    for (const line of lines) {
      const row = document.createElement('div');
      row.className = 'log-line';

      const meta = document.createElement('span');
      meta.className = 'log-meta';
      const ts = formatClock(baseEpoch + idx * 137 + (seedOffset % 97));
      const lvl = levels[(idx + seedOffset) % levels.length];
      const scope = scopes[(idx + Math.floor(seedOffset / 10)) % scopes.length];
      meta.textContent = `[${ts}] [${lvl}] [${scope}]`;

      const msg = document.createElement('span');
      msg.className = 'log-msg';
      msg.textContent = line;

      row.append(meta, msg);
      container.appendChild(row);
      idx += 1;
    }
  }
  return container;
}

function renderDisguisedTextBlock(
  targetEl: HTMLElement,
  rawText: string,
  headerComment: string,
  seedOffset = 0,
  baseLine = 1,
): string {
  if (!state) return '';
  targetEl.innerHTML = '';
  const mode = state.stealth.textMask;
  const paragraphs = splitReadableLines(rawText, 38);

  if (mode === 'chameleon') {
    const built = buildChameleonBufferElement(paragraphs, seedOffset);
    targetEl.appendChild(built.element);
    return built.fileLabel;
  }
  if (mode === 'diff') {
    const fileTarget = chameleonSnippets[0]?.filePath ?? 'src/runtime/buffer.ts';
    targetEl.appendChild(buildDiffBufferElement(paragraphs, baseLine, fileTarget));
    return `${fileTarget} (diff) · Ln ${baseLine}`;
  }
  if (mode === 'comment') {
    targetEl.appendChild(buildCodeBufferElement(paragraphs, baseLine, headerComment, seedOffset));
    const segHex = Math.floor(seedOffset / 700)
      .toString(16)
      .padStart(3, '0');
    return `src/buffer/seg_${segHex}.ts · Ln ${baseLine}, Col 1`;
  }
  if (mode === 'log') {
    targetEl.appendChild(buildLogBufferElement(paragraphs, seedOffset));
    return `log://stream/seg_${seedOffset}`;
  }

  const plain = document.createElement('div');
  plain.className = 'plain-buffer';
  plain.textContent = rawText;
  targetEl.appendChild(plain);
  return `doc://plain/${seedOffset}`;
}

function navigateIframe(url: string, persist = true): void {
  const clean = url.trim();
  if (!clean.startsWith('https://weread.qq.com/')) {
    showToast('Only https://weread.qq.com/ URLs are allowed', true);
    return;
  }
  el.wrUrlInput.value = clean;
  if (iframeLoadedUrl !== clean) {
    el.wereadFrame.src = clean;
    iframeLoadedUrl = clean;
  }
  if (persist && state && state.lastWeReadUrl !== clean) {
    state.lastWeReadUrl = clean;
    void saveStatePatch({ lastWeReadUrl: clean });
  }
}

async function saveStatePatch(patch: Record<string, unknown>): Promise<void> {
  try {
    const data = await bridge.callTool<{
      state?: MoyuState;
      hasWeReadCookie?: boolean;
      agentStatus?: AgentHookStatus;
    }>('moyu_save_state', patch);
    if (data.state) {
      state = data.state;
      if (data.agentStatus) agentStatus = data.agentStatus;
      renderAll();
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), true);
  }
}

function setToolbarCollapsed(collapsed: boolean, persist = true): void {
  if (!state) return;
  state.stealth.toolbarCollapsed = collapsed;
  renderStealth();
  if (persist) {
    void saveStatePatch({ stealth: { toolbarCollapsed: collapsed } });
  }
}

function switchTab(tab: ReaderTab): void {
  if (!state) return;
  state.activeTab = tab;
  renderTabs();
  renderStealth();
  void saveStatePatch({ activeTab: tab });
  if (tab === 'local' && state.activeLocalBookId && !currentPage) {
    void loadLocalPage(state.activeLocalBookId);
  }
  if (tab === 'feeds' && state.cachedFeeds.length === 0) {
    void refreshFeedsAction();
  }
}

function renderTabs(): void {
  if (!state) return;
  for (const btn of el.tabs) {
    btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
  }
  el.panels.weread.classList.toggle('active', state.activeTab === 'weread');
  el.panels.shelf.classList.toggle('active', state.activeTab === 'shelf');
  el.panels.local.classList.toggle('active', state.activeTab === 'local');
  el.panels.feeds.classList.toggle('active', state.activeTab === 'feeds');
}

function renderStealth(): void {
  if (!state) return;
  const {
    filter,
    opacity,
    fontSize,
    lineHeight,
    hideCovers,
    autoMask,
    textMask,
    toolbarCollapsed,
    idleTimeoutSec,
    showStockBar,
  } = state.stealth;

  el.btnCycleFilter.textContent = formatFilterLabel(filter);
  el.btnCycleAutoMask.textContent = formatAutoMaskLabel(autoMask);
  el.btnCycleTextMask.textContent = formatTextMaskLabel(textMask);
  el.btnToggleToolbar.classList.toggle('active', !toolbarCollapsed);

  el.globalCfg.classList.toggle('hidden', toolbarCollapsed);
  el.subbars.weread.classList.toggle('hidden', toolbarCollapsed);
  el.subbars.shelf.classList.toggle('hidden', toolbarCollapsed);
  el.subbars.local.classList.toggle('hidden', toolbarCollapsed);
  el.subbars.feeds.classList.toggle('hidden', toolbarCollapsed);

  el.btnStocksToggle.textContent = `Bar:${showStockBar ? 'On' : 'Off'}`;
  el.btnIdleCycle.textContent = formatIdleLabel(idleTimeoutSec);
  el.telemetryBar.classList.toggle('hidden', !showStockBar);
  if (document.activeElement !== el.stockSymbolsInput) {
    el.stockSymbolsInput.value = state.stockSymbols.join(',');
  }

  el.wereadFrame.classList.remove('filter-none', 'filter-dark', 'filter-gray');
  el.wereadFrame.classList.add(`filter-${filter}`);

  const pct = Math.round(opacity * 100);
  document.documentElement.style.setProperty('--frame-opacity', String(opacity));
  el.wrOpacityRange.value = String(pct);
  el.wrOpacityVal.textContent = `${pct}%`;

  el.btnToggleCovers.textContent = `Thumb:${hideCovers ? 'Off' : 'On'}`;
  for (const target of [el.localReaderBody, el.notesContent, el.feedDetailContent]) {
    target.style.fontSize = `${fontSize}px`;
    target.style.lineHeight = String(lineHeight);
  }
}

function renderTelemetryAndAgent(): void {
  if (!state) return;
  el.telemetryMetrics.innerHTML = '';
  if (state.cachedStocks.length === 0) {
    el.telemetryMetrics.textContent = `metrics: ${state.stockSymbols.slice(0, 3).join(', ')} (click to poll)`;
  } else {
    for (const m of state.cachedStocks) {
      const span = document.createElement('span');
      span.className = 'metric-item';
      span.textContent = m.telemetryText;
      span.title = `${m.name} (${m.symbol}) · ${m.price} · ${m.changePct}`;
      el.telemetryMetrics.appendChild(span);
    }
  }

  if (agentStatus.state === 'ready') {
    el.agentHookPill.textContent = `tsserver: [ready · ${agentStatus.source}]`;
    el.agentHookPill.classList.add('ready');
    el.agentHookPill.title = agentStatus.message || `${agentStatus.source} finished task (click to clear)`;
  } else if (agentStatus.state === 'working') {
    el.agentHookPill.textContent = `tsserver: indexing (${agentStatus.source})`;
    el.agentHookPill.classList.remove('ready');
  } else {
    el.agentHookPill.textContent = 'tsserver: idle';
    el.agentHookPill.classList.remove('ready');
  }
}

function renderBookmarks(): void {
  if (!state) return;
  el.wrBookmarks.innerHTML = '';
  for (const bm of state.bookmarks) {
    const chip = document.createElement('span');
    chip.className = 'bm-chip';

    const goBtn = document.createElement('button');
    goBtn.textContent = bm.title;
    goBtn.title = bm.url;
    goBtn.onclick = () => navigateIframe(bm.url, true);

    const delBtn = document.createElement('button');
    delBtn.className = 'bm-del';
    delBtn.textContent = '×';
    delBtn.title = 'Unpin';
    delBtn.onclick = async () => {
      try {
        const res = await bridge.callTool<{ state: MoyuState }>('moyu_remove_bookmark', { id: bm.id });
        state = res.state;
        renderBookmarks();
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    };

    chip.append(goBtn, delBtn);
    el.wrBookmarks.appendChild(chip);
  }
}

function formatReadTime(ts: number): string {
  if (!ts) return '--';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '--';
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function renderShelf(): void {
  if (!state) return;
  const keyword = el.shelfSearch.value.trim().toLowerCase();
  const books = state.cachedShelf.filter(
    (b) => !keyword || b.title.toLowerCase().includes(keyword) || b.author.toLowerCase().includes(keyword),
  );

  el.shelfList.innerHTML = '';
  if (books.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const prefix = document.createElement('span');
    prefix.textContent = hasCookie ? '// Index cache empty · ' : '// No session token · ';
    const action = document.createElement('button');
    action.className = 'inline-action';
    action.textContent = hasCookie ? 'sync now' : 'configure auth';
    action.onclick = () => {
      setToolbarCollapsed(false);
      if (!hasCookie) {
        el.cookiePanel.classList.remove('hidden');
        el.cookieInput.focus();
      } else {
        el.btnShelfSync.click();
      }
    };
    empty.append(prefix, action);
    el.shelfList.appendChild(empty);
    return;
  }

  books.forEach((book, idx) => {
    const row = document.createElement('div');
    row.className = 'book-row';

    const prefix = document.createElement('span');
    prefix.className = 'book-prefix';
    prefix.textContent = `[${String(idx + 1).padStart(2, '0')}]`;
    row.appendChild(prefix);

    if (!state!.stealth.hideCovers && book.cover) {
      const img = document.createElement('img');
      img.className = 'book-cover';
      img.src = book.cover;
      img.alt = '';
      row.appendChild(img);
    }

    const meta = document.createElement('div');
    meta.className = 'book-meta';
    const title = document.createElement('span');
    title.className = 'book-title';
    title.textContent = book.title;
    title.title = `${book.title} — ${book.author}`;
    const sub = document.createElement('span');
    sub.className = 'book-sub';
    sub.textContent = `${book.author} · ${book.readingProgress}% · ${formatReadTime(book.readUpdateTime)}`;
    meta.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'book-actions';

    const readBtn = document.createElement('button');
    readBtn.className = 'ghost-btn';
    readBtn.textContent = 'view';
    readBtn.onclick = () => {
      if (!state) return;
      state.activeTab = 'weread';
      renderTabs();
      navigateIframe(book.readerUrl, true);
      void saveStatePatch({ activeTab: 'weread', lastWeReadUrl: book.readerUrl });
    };

    const noteBtn = document.createElement('button');
    noteBtn.className = 'ghost-btn';
    noteBtn.textContent = 'notes';
    noteBtn.onclick = () => void openBookNotes(book);

    const extBtn = document.createElement('button');
    extBtn.className = 'ghost-btn';
    extBtn.textContent = '↗';
    extBtn.onclick = () => {
      void bridge.openLink(book.readerUrl);
    };

    actions.append(readBtn, noteBtn, extBtn);
    row.append(meta, actions);
    el.shelfList.appendChild(row);
  });
}

function renderCurrentNotes(): void {
  if (!state || !currentNotesBook || !currentNotesData) return;
  const book = currentNotesBook;
  const notes = currentNotesData;

  el.notesTitle.textContent = `${book.title} (${notes.totalBookmarks} marks / ${notes.totalReviews} notes)`;
  if (notes.chapters.length === 0) {
    el.notesContent.innerHTML = '<div class="empty-state">// No annotations found for this entry.</div>';
    return;
  }

  const lines: string[] = [];
  for (const ch of notes.chapters) {
    lines.push(`[${ch.chapterTitle}]`);
    for (const bm of ch.bookmarks) {
      lines.push(bm.markText);
    }
    for (const rev of ch.reviews) {
      if (rev.abstract) lines.push(rev.abstract);
      if (rev.content) lines.push(`@note: ${rev.content}`);
    }
  }
  renderDisguisedTextBlock(
    el.notesContent,
    lines.join('\n\n'),
    `@entry ${book.bookId} · ${notes.totalBookmarks} marks`,
    Number(book.bookId.slice(-4)) || 12,
    1,
  );
}

async function openBookNotes(book: WeReadBookSummary): Promise<void> {
  currentNotesBook = book;
  currentNotesData = null;
  el.notesTitle.textContent = `loading ${book.bookId}...`;
  el.notesContent.innerHTML = '';
  el.shelfList.classList.add('hidden');
  el.notesView.classList.remove('hidden');

  try {
    const res = await bridge.callTool<{ notes: WeReadBookNotesResult }>('moyu_weread_get_notes', {
      bookId: book.bookId,
    });
    currentNotesData = res.notes;

    const mdLines: string[] = [`# ${book.title}`, ''];
    for (const ch of res.notes.chapters) {
      mdLines.push(`## ${ch.chapterTitle}`, '');
      for (const bm of ch.bookmarks) mdLines.push(`> ${bm.markText}`, '');
      for (const rev of ch.reviews) {
        if (rev.abstract) mdLines.push(`> ${rev.abstract}`, '');
        if (rev.content) mdLines.push(`- Note: ${rev.content}`, '');
      }
    }
    currentNotesMarkdown = mdLines.join('\n');
    renderCurrentNotes();
  } catch (err) {
    el.notesTitle.textContent = book.title;
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = err instanceof Error ? err.message : String(err);
    el.notesContent.appendChild(empty);
  }
}

function renderLocalEmptyState(): void {
  el.localReaderBody.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  const txt = document.createElement('span');
  txt.textContent = '// No buffer loaded (.epub / .txt / .md) · ';
  const pickBtn = document.createElement('button');
  pickBtn.className = 'inline-action';
  pickBtn.textContent = 'pick file';
  pickBtn.onclick = () => void triggerBrowseLocalFile();
  const sep = document.createElement('span');
  sep.textContent = ' or ';
  const pathBtn = document.createElement('button');
  pathBtn.className = 'inline-action';
  pathBtn.textContent = 'enter path';
  pathBtn.onclick = () => {
    setToolbarCollapsed(false);
    el.localPathInput.focus();
  };
  const dropHint = document.createElement('span');
  dropHint.textContent = ' (or drag & drop here)';
  empty.append(txt, pickBtn, sep, pathBtn, dropHint);
  el.localReaderBody.appendChild(empty);
  el.localStatusMeta.textContent = 'buffer://idle';
  el.localProgress.textContent = 'UTF-8 · 0.0%';
}

function renderLocalControls(): void {
  if (!state) return;
  el.localBookSelect.innerHTML = '';
  if (state.localBooks.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(no buffer)';
    el.localBookSelect.appendChild(opt);
    el.localChapterSelect.innerHTML = '';
    renderLocalEmptyState();
    return;
  }

  for (const book of state.localBooks) {
    const opt = document.createElement('option');
    opt.value = book.id;
    const fmt = (book.format ?? 'txt').toUpperCase();
    opt.textContent = `${book.title} [${fmt}]`;
    opt.selected = book.id === state.activeLocalBookId;
    el.localBookSelect.appendChild(opt);
  }

  const activeBook: LocalBookMeta | undefined =
    state.localBooks.find((b) => b.id === state?.activeLocalBookId) ?? state.localBooks[0];
  if (activeBook) {
    renderChapterSelect(activeBook);
  }
}

function renderChapterSelect(book: LocalBookMeta): void {
  el.localChapterSelect.innerHTML = '';
  if (book.chapters.length === 0) {
    const opt = document.createElement('option');
    opt.value = '0';
    opt.textContent = 'seg_00 (sequential)';
    el.localChapterSelect.appendChild(opt);
    return;
  }
  for (const ch of book.chapters) {
    const opt = document.createElement('option');
    opt.value = String(ch.offset);
    opt.textContent = ch.title;
    el.localChapterSelect.appendChild(opt);
  }
}

function renderCurrentLocalPage(): void {
  if (!state || !currentPage) return;
  const page = currentPage;
  const activeBook = state.localBooks.find((b) => b.id === page.bookId);
  const enc = (activeBook?.format === 'epub' ? 'EPUB' : (activeBook?.encoding ?? 'utf-8')).toUpperCase();
  const baseLine = Math.floor(page.offset / 28) + 1;
  const segHex = Math.floor(page.offset / 700)
    .toString(16)
    .padStart(3, '0');

  const fileLabel = renderDisguisedTextBlock(
    el.localReaderBody,
    page.text,
    `@segment seg_${segHex} · offset ${page.offset}/${page.totalLength}`,
    page.offset,
    baseLine,
  );

  el.localReaderBody.scrollTop = 0;
  el.localStatusMeta.textContent = fileLabel;
  el.localStatusMeta.title = `${page.title} · ${page.currentChapter} (click to toggle CFG)`;
  el.localProgress.textContent = `${enc} · ${page.progressPercent}%`;

  if (activeBook && activeBook.chapters.length > 0) {
    let matchedOffset = activeBook.chapters[0].offset;
    for (let i = activeBook.chapters.length - 1; i >= 0; i -= 1) {
      if (activeBook.chapters[i].offset <= page.offset) {
        matchedOffset = activeBook.chapters[i].offset;
        break;
      }
    }
    el.localChapterSelect.value = String(matchedOffset);
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

async function importDroppedOrPickedFile(file: File): Promise<void> {
  const maxInlineBytes = 25 * 1024 * 1024;
  if (file.size > maxInlineBytes) {
    setToolbarCollapsed(false);
    el.localPathInput.focus();
    showToast('File > 25 MiB: paste local disk path in CFG -> Load', true);
    return;
  }
  try {
    showToast(`Loading ${file.name}...`);
    const base64Data = arrayBufferToBase64(await file.arrayBuffer());
    const res = await bridge.callTool<{ book: LocalBookMeta; state: MoyuState }>('moyu_local_import', {
      fileName: file.name,
      base64Data,
    });
    state = res.state;
    renderLocalControls();
    await loadLocalPage(res.book.id, res.book.offset);
    setToolbarCollapsed(true);
    showToast(`Loaded ${res.book.title}`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), true);
  }
}

async function triggerBrowseLocalFile(): Promise<void> {
  if (bridge.pickLocalFile) {
    try {
      const res = await bridge.pickLocalFile();
      if (!res) return;
      const typed = res as { book?: LocalBookMeta; state?: MoyuState };
      if (typed.state) state = typed.state;
      renderLocalControls();
      if (typed.book) {
        await loadLocalPage(typed.book.id, typed.book.offset);
        setToolbarCollapsed(true);
        showToast(`Loaded ${typed.book.title}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
    return;
  }
  el.localFilePicker.value = '';
  el.localFilePicker.click();
}

async function loadLocalPage(bookId: string, offset?: number): Promise<void> {
  try {
    const res = await bridge.callTool<{ page: LocalTxtPageResult; state: MoyuState }>('moyu_local_read_page', {
      bookId,
      offset,
      pageSize: 700,
    });
    currentPage = res.page;
    state = res.state;
    renderCurrentLocalPage();
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), true);
  }
}

function renderFeeds(): void {
  if (!state) return;
  for (const btn of el.feedSrcBtns) {
    btn.classList.toggle('active', btn.dataset.source === state.activeFeedSource);
  }
  el.customFeedRow.classList.toggle('hidden', state.activeFeedSource !== 'custom');
  if (document.activeElement !== el.customFeedInput) {
    el.customFeedInput.value = state.customFeedUrl ?? '';
  }

  const kw = el.feedsSearch.value.trim().toLowerCase();
  const list = state.cachedFeeds.filter(
    (item) => !kw || item.title.toLowerCase().includes(kw) || item.summary.toLowerCase().includes(kw),
  );

  el.feedsList.innerHTML = '';
  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const prefix = document.createElement('span');
    prefix.textContent = `// Stream [${state.activeFeedSource}] empty · `;
    const btn = document.createElement('button');
    btn.className = 'inline-action';
    btn.textContent = state.activeFeedSource === 'custom' ? 'configure RSS URL' : 'fetch stream';
    btn.onclick = () => {
      if (state?.activeFeedSource === 'custom' && !state.customFeedUrl) {
        setToolbarCollapsed(false);
        el.customFeedInput.focus();
      } else {
        void refreshFeedsAction();
      }
    };
    empty.append(prefix, btn);
    el.feedsList.appendChild(empty);
    return;
  }

  list.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'book-row clickable';

    const prefix = document.createElement('span');
    prefix.className = 'book-prefix';
    prefix.textContent = `[${String(idx + 1).padStart(2, '0')}]`;

    const meta = document.createElement('div');
    meta.className = 'book-meta';
    const title = document.createElement('span');
    title.className = 'book-title';
    title.textContent = item.title;
    title.title = item.title;
    const sub = document.createElement('span');
    sub.className = 'book-sub';
    sub.textContent = item.meta;
    meta.append(title, sub);

    row.onclick = () => openFeedDetail(item);
    row.append(prefix, meta);
    el.feedsList.appendChild(row);
  });
}

function renderCurrentFeedDetail(): void {
  if (!state || !currentFeedItem) return;
  el.feedDetailTitle.textContent = `${currentFeedItem.title} (${currentFeedItem.meta})`;
  renderDisguisedTextBlock(
    el.feedDetailContent,
    currentFeedItem.summary,
    `@stream ${currentFeedItem.source} · ${currentFeedItem.id}`,
    currentFeedItem.title.length * 19,
    1,
  );
}

function openFeedDetail(item: FeedItem): void {
  currentFeedItem = item;
  el.feedsList.classList.add('hidden');
  el.feedDetail.classList.remove('hidden');
  renderCurrentFeedDetail();
}

async function refreshFeedsAction(source?: FeedSourceId, customUrl?: string): Promise<void> {
  el.btnFeedsRefresh.disabled = true;
  el.btnFeedsRefresh.textContent = 'Fetch...';
  try {
    const res = await bridge.callTool<{ items: FeedItem[]; state: MoyuState }>('moyu_feeds_fetch', {
      source: source ?? state?.activeFeedSource,
      customUrl: customUrl ?? state?.customFeedUrl,
    });
    state = res.state;
    currentFeedItem = null;
    el.feedDetail.classList.add('hidden');
    el.feedsList.classList.remove('hidden');
    renderFeeds();
    showToast(`Fetched ${res.items.length} entries`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), true);
  } finally {
    el.btnFeedsRefresh.disabled = false;
    el.btnFeedsRefresh.textContent = 'Fetch';
  }
}

async function refreshStocksAction(symbolsText?: string): Promise<void> {
  el.btnStocksRefresh.disabled = true;
  try {
    const res = await bridge.callTool<{ metrics: StockMetric[]; state: MoyuState }>('moyu_stocks_quote', {
      symbolsText,
    });
    state = res.state;
    renderTelemetryAndAgent();
    if (symbolsText !== undefined) {
      showToast(`Updated ${res.metrics.length} metrics`);
    }
  } catch (err) {
    if (symbolsText !== undefined) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  } finally {
    el.btnStocksRefresh.disabled = false;
  }
}

function applyBootstrapPayload(payload: Record<string, unknown>): void {
  if (payload.state) {
    state = payload.state as MoyuState;
  }
  if (typeof payload.hasWeReadCookie === 'boolean') {
    hasCookie = payload.hasWeReadCookie;
  }
  if (payload.agentStatus) {
    agentStatus = payload.agentStatus as AgentHookStatus;
  }
  if (Array.isArray(payload.chameleonSnippets) && payload.chameleonSnippets.length > 0) {
    chameleonSnippets = payload.chameleonSnippets as ChameleonSnippet[];
  }
  if (payload.page) {
    currentPage = payload.page as LocalTxtPageResult;
  }
  renderAll();
}

function renderAll(): void {
  if (!state) return;
  renderTabs();
  renderStealth();
  renderTelemetryAndAgent();
  renderBookmarks();
  renderShelf();
  renderLocalControls();
  renderFeeds();

  if (currentPage) renderCurrentLocalPage();
  if (currentNotesData) renderCurrentNotes();
  if (currentFeedItem) renderCurrentFeedDetail();

  el.btnWrExternal.classList.toggle('hidden', !bridge.canOpenExternalLinks);
  el.btnFeedExt.classList.toggle('hidden', !bridge.canOpenExternalLinks);

  if (state.lastWeReadUrl && !iframeLoadedUrl) {
    navigateIframe(state.lastWeReadUrl, false);
  }
  if (state.activeTab === 'local' && state.activeLocalBookId && !currentPage) {
    void loadLocalPage(state.activeLocalBookId);
  }
}

function bindEvents(): void {
  document.documentElement.addEventListener('mouseleave', handlePointerLeave);
  document.documentElement.addEventListener('mouseenter', handlePointerEnter);
  document.documentElement.addEventListener('pointermove', handlePointerEnter);
  document.documentElement.addEventListener('wheel', recordActivity, { passive: true });
  document.documentElement.addEventListener('click', recordActivity);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state?.stealth.autoMask === 'boss' && !manualBossLocked) {
      autoBossTriggered = true;
      syncMaskPresentation();
    } else if (document.visibilityState === 'visible') {
      // Refresh shared state when returning from TUI or another host
      void (async () => {
        try {
          const fresh = await bridge.callTool<{ state?: MoyuState; agentStatus?: AgentHookStatus }>('moyu_get_state');
          if (fresh.agentStatus) agentStatus = fresh.agentStatus;
          if (fresh.state) {
            const prevActiveId = state?.activeLocalBookId;
            const prevOffset = state?.localBooks.find((b) => b.id === prevActiveId)?.offset;
            state = fresh.state;
            renderAll();
            const nextBook = state.localBooks.find((b) => b.id === state?.activeLocalBookId);
            if (nextBook && (nextBook.id !== prevActiveId || nextBook.offset !== prevOffset)) {
              await loadLocalPage(nextBook.id, nextBook.offset);
            }
          }
        } catch {
          // ignore background sync error
        }
      })();
    }
  });

  // Periodic idle timeout check + agent hook status & stock telemetry poll + live boss output tick
  window.setInterval(() => {
    if (state && state.stealth.idleTimeoutSec > 0 && !isBossVisible()) {
      if (Date.now() - lastActivityAt >= state.stealth.idleTimeoutSec * 1000) {
        idleBossTriggered = true;
        syncMaskPresentation();
      }
    }
    if (isBossVisible()) {
      appendLiveBossTick();
    }
  }, 5000);

  window.setInterval(async () => {
    try {
      const res = await bridge.callTool<{ agentStatus?: AgentHookStatus }>('moyu_agent_poll');
      if (res.agentStatus) {
        agentStatus = res.agentStatus;
        renderTelemetryAndAgent();
      }
    } catch {
      // ignore background poll error
    }
  }, 6000);

  window.setInterval(() => {
    if (state?.stealth.showStockBar && !isBossVisible() && document.visibilityState === 'visible') {
      void refreshStocksAction();
    }
  }, 35000);

  for (const btn of el.tabs) {
    btn.onclick = () => {
      const tab = btn.dataset.tab as ReaderTab | undefined;
      if (tab) switchTab(tab);
    };
  }

  el.btnCycleTextMask.onclick = () => {
    if (!state) return;
    const order: TextMaskMode[] = ['comment', 'chameleon', 'diff', 'log', 'plain'];
    const next = order[(order.indexOf(state.stealth.textMask) + 1) % order.length];
    state.stealth.textMask = next;
    renderStealth();
    renderCurrentLocalPage();
    renderCurrentNotes();
    renderCurrentFeedDetail();
    void saveStatePatch({ stealth: { textMask: next } });
  };

  el.btnCycleFilter.onclick = () => {
    if (!state) return;
    const order: StealthFilter[] = ['dark', 'gray', 'none'];
    const next = order[(order.indexOf(state.stealth.filter) + 1) % order.length];
    state.stealth.filter = next;
    renderStealth();
    void saveStatePatch({ stealth: { filter: next } });
  };

  el.btnCycleAutoMask.onclick = () => {
    if (!state) return;
    const order: AutoMaskMode[] = ['boss', 'dim', 'off'];
    const next = order[(order.indexOf(state.stealth.autoMask) + 1) % order.length];
    state.stealth.autoMask = next;
    if (next === 'off') {
      autoBossTriggered = false;
      autoDimTriggered = false;
      syncMaskPresentation();
    }
    renderStealth();
    void saveStatePatch({ stealth: { autoMask: next } });
  };

  el.btnToggleToolbar.onclick = () => {
    if (!state) return;
    setToolbarCollapsed(!state.stealth.toolbarCollapsed);
  };

  el.localStatusMeta.onclick = () => {
    if (!state) return;
    setToolbarCollapsed(!state.stealth.toolbarCollapsed);
  };

  // Global CFG: Stocks & Idle timeout
  el.btnStocksRefresh.onclick = () => void refreshStocksAction(el.stockSymbolsInput.value);
  el.stockSymbolsInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void refreshStocksAction(el.stockSymbolsInput.value);
  });
  el.telemetryMetrics.onclick = () => void refreshStocksAction();

  el.btnStocksToggle.onclick = () => {
    if (!state) return;
    const showStockBar = !state.stealth.showStockBar;
    state.stealth.showStockBar = showStockBar;
    renderStealth();
    void saveStatePatch({ stealth: { showStockBar } });
  };

  el.btnIdleCycle.onclick = () => {
    if (!state) return;
    const presets = [45, 90, 180, 0];
    const idx = presets.indexOf(state.stealth.idleTimeoutSec);
    const next = presets[(idx + 1) % presets.length];
    state.stealth.idleTimeoutSec = next;
    renderStealth();
    void saveStatePatch({ stealth: { idleTimeoutSec: next } });
  };

  el.agentHookPill.onclick = async () => {
    try {
      const res = await bridge.callTool<{ agentStatus: AgentHookStatus }>('moyu_agent_ack');
      agentStatus = res.agentStatus;
      renderTelemetryAndAgent();
    } catch {
      // ignore
    }
  };

  el.btnBoss.onclick = () => toggleManualBoss();
  el.btnBossResume.onclick = () => toggleManualBoss(false);

  // Tab 1: Remote View
  el.btnWrShelf.onclick = () => navigateIframe('https://weread.qq.com/web/shelf', true);
  el.btnWrHome.onclick = () => navigateIframe('https://weread.qq.com/', true);
  el.btnWrReload.onclick = () => {
    const target = el.wrUrlInput.value.trim() || state?.lastWeReadUrl || 'https://weread.qq.com/web/shelf';
    iframeLoadedUrl = '';
    navigateIframe(target, false);
  };
  el.btnWrExternal.onclick = () => {
    const target = el.wrUrlInput.value.trim() || state?.lastWeReadUrl || 'https://weread.qq.com/web/shelf';
    void bridge.openLink(target);
  };
  el.btnWrGo.onclick = () => navigateIframe(el.wrUrlInput.value, true);
  el.wrUrlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') navigateIframe(el.wrUrlInput.value, true);
  });
  el.btnWrBookmark.onclick = () => {
    const url = el.wrUrlInput.value.trim() || state?.lastWeReadUrl || 'https://weread.qq.com/web/shelf';
    if (!url.startsWith('https://weread.qq.com/')) {
      showToast('Only https://weread.qq.com/ URLs supported', true);
      return;
    }
    const isHidden = el.wrPinRow.classList.contains('hidden');
    if (isHidden) {
      el.wrPinTitle.value = url.includes('/web/shelf') ? 'shelf' : 'doc';
      el.wrPinRow.classList.remove('hidden');
      el.wrPinTitle.focus();
      el.wrPinTitle.select();
    } else {
      el.wrPinRow.classList.add('hidden');
    }
  };
  const submitPinBookmark = async (): Promise<void> => {
    const url = el.wrUrlInput.value.trim() || state?.lastWeReadUrl || 'https://weread.qq.com/web/shelf';
    if (!url.startsWith('https://weread.qq.com/')) {
      showToast('Only https://weread.qq.com/ URLs supported', true);
      return;
    }
    const title = el.wrPinTitle.value.trim() || 'doc';
    try {
      const res = await bridge.callTool<{ state: MoyuState }>('moyu_add_bookmark', { title, url });
      state = res.state;
      el.wrPinRow.classList.add('hidden');
      renderBookmarks();
      showToast('Pinned');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };
  el.btnWrPinSave.onclick = () => void submitPinBookmark();
  el.btnWrPinCancel.onclick = () => el.wrPinRow.classList.add('hidden');
  el.wrPinTitle.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submitPinBookmark();
    }
  });
  el.wrOpacityRange.addEventListener('input', () => {
    if (!state) return;
    const opacity = Number(el.wrOpacityRange.value) / 100;
    state.stealth.opacity = opacity;
    renderStealth();
  });
  el.wrOpacityRange.addEventListener('change', () => {
    const opacity = Number(el.wrOpacityRange.value) / 100;
    void saveStatePatch({ stealth: { opacity } });
  });

  // Tab 2: Index & Annotations
  el.btnCookieToggle.onclick = () => el.cookiePanel.classList.toggle('hidden');
  el.btnToggleCovers.onclick = () => {
    if (!state) return;
    const hideCovers = !state.stealth.hideCovers;
    state.stealth.hideCovers = hideCovers;
    renderStealth();
    renderShelf();
    void saveStatePatch({ stealth: { hideCovers } });
  };
  el.shelfSearch.addEventListener('input', () => renderShelf());

  el.btnCookieSave.onclick = async () => {
    const cookie = el.cookieInput.value.trim();
    if (!cookie) {
      showToast('Paste Cookie value first', true);
      return;
    }
    try {
      const res = await bridge.callTool<{ hasWeReadCookie: boolean }>('moyu_weread_set_cookie', { cookie });
      hasCookie = Boolean(res.hasWeReadCookie);
      el.cookieInput.value = '';
      el.cookiePanel.classList.add('hidden');
      showToast('Session token saved');
      await syncShelfAction();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  el.btnCookieClear.onclick = async () => {
    try {
      await bridge.callTool('moyu_weread_set_cookie', { cookie: '' });
      hasCookie = false;
      renderShelf();
      showToast('Session token cleared');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const syncShelfAction = async () => {
    el.btnShelfSync.disabled = true;
    el.btnShelfSync.textContent = 'Sync...';
    try {
      const res = await bridge.callTool<{ books: WeReadBookSummary[]; state: MoyuState }>('moyu_weread_sync_shelf');
      state = res.state;
      hasCookie = true;
      el.notesView.classList.add('hidden');
      el.shelfList.classList.remove('hidden');
      renderShelf();
      showToast(`Synced ${res.books.length} entries`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      el.btnShelfSync.disabled = false;
      el.btnShelfSync.textContent = 'Sync';
    }
  };
  el.btnShelfSync.onclick = () => void syncShelfAction();

  el.btnNotesBack.onclick = () => {
    el.notesView.classList.add('hidden');
    el.shelfList.classList.remove('hidden');
  };

  el.btnNotesCopy.onclick = async () => {
    if (!currentNotesMarkdown) return;
    try {
      await navigator.clipboard.writeText(currentNotesMarkdown);
      showToast('Copied Markdown');
    } catch {
      showToast('Clipboard blocked by sandbox; select text manually', true);
    }
  };

  // Tab 3: Local Buffer
  el.btnLocalImport.onclick = async () => {
    const filePath = el.localPathInput.value.trim();
    if (!filePath) {
      showToast('Enter local .epub / .txt / .md path', true);
      return;
    }
    try {
      const res = await bridge.callTool<{ book: LocalBookMeta; state: MoyuState }>('moyu_local_import', { filePath });
      state = res.state;
      el.localPathInput.value = '';
      renderLocalControls();
      await loadLocalPage(res.book.id, res.book.offset);
      setToolbarCollapsed(true);
      showToast(`Loaded ${res.book.title}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  el.localPathInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el.btnLocalImport.click();
  });

  el.btnLocalBrowse.onclick = () => void triggerBrowseLocalFile();
  el.localFilePicker.addEventListener('change', () => {
    const picked = el.localFilePicker.files?.[0];
    if (picked) {
      void importDroppedOrPickedFile(picked);
    }
  });

  el.panels.local.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.panels.local.classList.add('drag-over');
  });
  el.panels.local.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && el.panels.local.contains(e.relatedTarget as Node)) return;
    el.panels.local.classList.remove('drag-over');
  });
  el.panels.local.addEventListener('drop', (e) => {
    e.preventDefault();
    el.panels.local.classList.remove('drag-over');
    const dropped = e.dataTransfer?.files?.[0];
    if (dropped) {
      void importDroppedOrPickedFile(dropped);
    }
  });

  el.localProgress.onclick = () => {
    if (!currentPage) return;
    const opening = el.localJumpBox.classList.contains('hidden');
    el.localJumpBox.classList.toggle('hidden', !opening);
    if (opening) {
      el.localJumpInput.value = `${currentPage.progressPercent}%`;
      el.localJumpInput.focus();
      el.localJumpInput.select();
    }
  };

  const applyLocalJump = (): void => {
    if (!currentPage) return;
    const raw = el.localJumpInput.value.trim();
    el.localJumpBox.classList.add('hidden');
    if (!raw) return;

    let targetOffset = currentPage.offset;
    if (raw.startsWith('@') || raw.startsWith('#')) {
      const parsedOffset = Number.parseInt(raw.slice(1), 10);
      if (!Number.isFinite(parsedOffset) || parsedOffset < 0) {
        showToast('Invalid @offset', true);
        return;
      }
      targetOffset = Math.min(Math.max(0, currentPage.totalLength - 1), parsedOffset);
    } else {
      const pct = Number.parseFloat(raw.replace(/%$/, ''));
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        showToast('Enter 0-100% or @offset', true);
        return;
      }
      targetOffset =
        pct >= 100
          ? Math.max(0, currentPage.totalLength - 350)
          : Math.floor((pct / 100) * currentPage.totalLength);
    }
    void loadLocalPage(currentPage.bookId, targetOffset);
  };

  el.btnLocalJumpGo.onclick = () => applyLocalJump();
  el.localJumpInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyLocalJump();
    }
  });

  el.localBookSelect.addEventListener('change', () => {
    const id = el.localBookSelect.value;
    if (!id || !state) return;
    state.activeLocalBookId = id;
    const book = state.localBooks.find((b) => b.id === id);
    if (book) renderChapterSelect(book);
    void loadLocalPage(id);
  });

  el.localChapterSelect.addEventListener('change', () => {
    if (!state?.activeLocalBookId) return;
    const offset = Number(el.localChapterSelect.value);
    if (Number.isFinite(offset)) {
      void loadLocalPage(state.activeLocalBookId, offset);
    }
  });

  el.btnLocalPrev.onclick = () => {
    if (currentPage) void loadLocalPage(currentPage.bookId, currentPage.prevOffset);
  };
  el.btnLocalNext.onclick = () => {
    if (currentPage) void loadLocalPage(currentPage.bookId, currentPage.nextOffset);
  };
  el.btnFontDec.onclick = () => {
    if (!state) return;
    const fontSize = Math.max(11, state.stealth.fontSize - 1);
    state.stealth.fontSize = fontSize;
    renderStealth();
    void saveStatePatch({ stealth: { fontSize } });
  };
  el.btnFontInc.onclick = () => {
    if (!state) return;
    const fontSize = Math.min(22, state.stealth.fontSize + 1);
    state.stealth.fontSize = fontSize;
    renderStealth();
    void saveStatePatch({ stealth: { fontSize } });
  };
  el.btnLocalDel.onclick = async () => {
    if (!state?.activeLocalBookId) return;
    try {
      const res = await bridge.callTool<{ state: MoyuState }>('moyu_local_delete', { bookId: state.activeLocalBookId });
      state = res.state;
      currentPage = null;
      renderLocalControls();
      if (state.activeLocalBookId) {
        await loadLocalPage(state.activeLocalBookId);
      }
      showToast('Unloaded buffer');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  // Tab 4: Stream Feeds
  for (const btn of el.feedSrcBtns) {
    btn.onclick = () => {
      const src = btn.dataset.source as FeedSourceId | undefined;
      if (!src || !state) return;
      state.activeFeedSource = src;
      renderFeeds();
      if (src === 'custom' && !state.customFeedUrl) {
        el.customFeedInput.focus();
      } else {
        void refreshFeedsAction(src);
      }
    };
  }
  el.btnFeedsRefresh.onclick = () => void refreshFeedsAction();
  el.btnCustomFeedGo.onclick = () => void refreshFeedsAction('custom', el.customFeedInput.value);
  el.customFeedInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void refreshFeedsAction('custom', el.customFeedInput.value);
  });
  el.feedsSearch.addEventListener('input', () => renderFeeds());
  el.btnFeedBack.onclick = () => {
    currentFeedItem = null;
    el.feedDetail.classList.add('hidden');
    el.feedsList.classList.remove('hidden');
  };
  el.btnFeedExt.onclick = () => {
    if (currentFeedItem?.url) void bridge.openLink(currentFeedItem.url);
  };

  // Global keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    recordActivity();
    if (e.key === 'Escape' || (e.altKey && (e.key === 'b' || e.key === 'B'))) {
      e.preventDefault();
      toggleManualBoss();
      return;
    }
    const target = e.target as HTMLElement | null;
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
    if (typing || isBossVisible() || state?.activeTab !== 'local' || !currentPage) return;

    if (e.key === 'ArrowRight' || e.key === 'j' || e.key === 'J' || e.key === 'PageDown') {
      e.preventDefault();
      void loadLocalPage(currentPage.bookId, currentPage.nextOffset);
    } else if (e.key === 'ArrowLeft' || e.key === 'k' || e.key === 'K' || e.key === 'PageUp') {
      e.preventDefault();
      void loadLocalPage(currentPage.bookId, currentPage.prevOffset);
    }
  });
}

async function init(): Promise<void> {
  refreshBossLog();
  bindEvents();

  await bridge.connect((payload) => {
    applyBootstrapPayload(payload);
  });

  if (!state) {
    try {
      const data = await bridge.callTool<Record<string, unknown>>('moyu_get_state');
      applyBootstrapPayload(data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  }

  if (state?.stealth.showStockBar && state.cachedStocks.length === 0) {
    void refreshStocksAction();
  }
}

void init();
