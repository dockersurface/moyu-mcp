import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import { MoyuDispatcher } from '../core/dispatcher.js';
import { readLocalBookPage } from '../core/localBook.js';
import { MoyuStore } from '../core/store.js';

const TICKER_STEP = 44;

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getMtimeSafe(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function injectWebviewCsp(rawHtml: string): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-src https://weread.qq.com https://*.weread.qq.com https://*.qq.com;" />`;
  const headEnd = rawHtml.indexOf('</head>');
  const headSlice = headEnd >= 0 ? rawHtml.slice(0, headEnd) : '';
  if (/<meta\s+http-equiv=["']Content-Security-Policy["']/i.test(headSlice)) {
    return rawHtml;
  }
  return rawHtml.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n    ${cspMeta}`);
}

class DocInspectorViewProvider implements vscode.WebviewViewProvider {
  public currentView?: vscode.WebviewView;
  private readonly extensionPath: string;
  private readonly dispatcher: MoyuDispatcher;
  private readonly onStateChanged: () => void;

  constructor(extensionPath: string, dispatcher: MoyuDispatcher, onStateChanged: () => void) {
    this.extensionPath = extensionPath;
    this.dispatcher = dispatcher;
    this.onStateChanged = onStateChanged;
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.currentView = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
    };

    const htmlPath = path.join(this.extensionPath, 'dist', 'app', 'index.html');
    const rawHtml = fs.existsSync(htmlPath)
      ? fs.readFileSync(htmlPath, 'utf-8')
      : '<!doctype html><html><body>Doc Inspector assets missing.</body></html>';
    webviewView.webview.html = injectWebviewCsp(rawHtml);

    webviewView.webview.onDidReceiveMessage(async (rawMsg: unknown) => {
      const msg = rawMsg as {
        type?: string;
        id?: number;
        name?: string;
        args?: Record<string, unknown>;
        url?: string;
      };
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'moyu-open-link' && typeof msg.url === 'string') {
        if (isSafeHttpUrl(msg.url)) {
          await vscode.env.openExternal(vscode.Uri.parse(msg.url.trim()));
        }
        return;
      }

      if (msg.type === 'moyu-pick-local-file' && typeof msg.id === 'number') {
        try {
          const picked = await vscode.window.showOpenDialog({
            canSelectMany: false,
            openLabel: 'Load Buffer',
            filters: {
              'Documents (.epub, .txt, .md)': ['epub', 'txt', 'md'],
            },
          });
          if (!picked || picked.length === 0) {
            await webviewView.webview.postMessage({
              type: 'moyu-rpc-result',
              id: msg.id,
              ok: true,
              data: { cancelled: true },
            });
            return;
          }
          const result = await this.dispatcher.dispatch('moyu_local_import', { filePath: picked[0].fsPath });
          await webviewView.webview.postMessage({
            type: 'moyu-rpc-result',
            id: msg.id,
            ok: true,
            data: result.data,
          });
          this.onStateChanged();
        } catch (err) {
          await webviewView.webview.postMessage({
            type: 'moyu-rpc-result',
            id: msg.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (msg.type === 'moyu-rpc' && typeof msg.id === 'number' && typeof msg.name === 'string') {
        try {
          const result = await this.dispatcher.dispatch(msg.name, msg.args ?? {});
          await webviewView.webview.postMessage({
            type: 'moyu-rpc-result',
            id: msg.id,
            ok: true,
            data: result.data,
          });
          this.onStateChanged();
        } catch (err) {
          await webviewView.webview.postMessage({
            type: 'moyu-rpc-result',
            id: msg.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    });
  }

  public pushBootstrap(extra: Record<string, unknown> = {}): void {
    if (!this.currentView) return;
    void this.currentView.webview.postMessage({
      type: 'moyu-push',
      payload: {
        ...this.dispatcher.getBootstrapPayload(),
        ...extra,
      },
    });
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
  const store = new MoyuStore(process.env.MOYU_DATA_DIR);
  const dispatcher = new MoyuDispatcher(store, wsRoot);

  let tickerMasked = false;
  let lastObservedStateMtime = getMtimeSafe(store.statePath);
  let lastObservedAgentMtime = getMtimeSafe(store.agentStatusPath);

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 18);
  statusBar.command = 'docInspector.toggleMask';

  const syncObservedMtimes = (): void => {
    lastObservedStateMtime = getMtimeSafe(store.statePath);
    lastObservedAgentMtime = getMtimeSafe(store.agentStatusPath);
  };

  const renderStatusTicker = (): void => {
    const state = store.reloadFromDisk();
    const agent = store.getAgentStatus();
    syncObservedMtimes();
    const agentBadge = agent.state === 'ready' ? ` · [ready:${agent.source}]` : '';

    if (tickerMasked) {
      const stockHint =
        state.stealth.showStockBar && state.cachedStocks[0] ? ` · ${state.cachedStocks[0].telemetryText}` : '';
      statusBar.text = `$(check) tsserver: 0 errors${stockHint}${agentBadge}`;
      statusBar.tooltip = 'Doc Inspector (masked) — click or press Alt+B to resume';
      statusBar.show();
      return;
    }

    const activeId = state.activeLocalBookId ?? state.localBooks[0]?.id;
    const book = activeId ? store.getLocalBook(activeId) : null;
    if (!book) {
      statusBar.text = `$(terminal) inspector: idle${agentBadge}`;
      statusBar.tooltip = 'Run "Doc Inspector: Load Local EPUB / TXT" or open Doc Inspector panel';
      statusBar.show();
      return;
    }

    try {
      const page = readLocalBookPage(book, book.offset, TICKER_STEP);
      const oneLine = page.text.replace(/\s+/g, ' ').trim().slice(0, TICKER_STEP);
      const ln = Math.floor(page.offset / 28) + 1;
      statusBar.text = `Ln ${ln} · // ${oneLine || '...'}${agentBadge}`;
      statusBar.tooltip = `${book.title} · ${page.currentChapter} (${page.progressPercent}%) — Alt+J Next / Alt+K Prev / Alt+B Mask`;
      statusBar.show();
    } catch {
      statusBar.text = `$(terminal) inspector: ready${agentBadge}`;
      statusBar.show();
    }
  };

  const provider = new DocInspectorViewProvider(context.extensionPath, dispatcher, renderStatusTicker);

  // Lightweight mtime poll (atomic-rename safe) to reflect external TUI / Claude / Codex / Antigravity updates live
  const diskWatchTimer = setInterval(() => {
    const stateMtime = getMtimeSafe(store.statePath);
    const agentMtime = getMtimeSafe(store.agentStatusPath);
    if (stateMtime !== lastObservedStateMtime || agentMtime !== lastObservedAgentMtime) {
      renderStatusTicker();
      provider.pushBootstrap();
    }
  }, 2500);

  const stepTicker = (delta: number): void => {
    const state = store.reloadFromDisk();
    const activeId = state.activeLocalBookId ?? state.localBooks[0]?.id;
    const book = activeId ? store.getLocalBook(activeId) : null;
    if (!book) {
      void vscode.commands.executeCommand('docInspector.importFile');
      return;
    }
    if (tickerMasked) {
      tickerMasked = false;
    }
    const nextOffset = Math.max(0, Math.min(book.totalLength - 1, book.offset + delta));
    store.updateLocalBookOffset(book.id, nextOffset);
    const fullPage = readLocalBookPage({ ...book, offset: nextOffset }, nextOffset, 700);
    renderStatusTicker();
    provider.pushBootstrap({ page: fullPage });
  };

  context.subscriptions.push(
    statusBar,
    { dispose: () => clearInterval(diskWatchTimer) },
    vscode.window.registerWebviewViewProvider('docInspector.panelView', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('docInspector.toggleMask', () => {
      tickerMasked = !tickerMasked;
      renderStatusTicker();
    }),
    vscode.commands.registerCommand('docInspector.nextLine', () => stepTicker(TICKER_STEP)),
    vscode.commands.registerCommand('docInspector.prevLine', () => stepTicker(-TICKER_STEP)),
    vscode.commands.registerCommand('docInspector.importFile', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Load Buffer',
        filters: {
          'Documents (.epub, .txt, .md)': ['epub', 'txt', 'md'],
        },
      });
      if (!picked || picked.length === 0) return;
      try {
        await dispatcher.dispatch('moyu_local_import', { filePath: picked[0].fsPath });
        tickerMasked = false;
        renderStatusTicker();
        provider.pushBootstrap();
      } catch (err) {
        void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
      }
    }),
  );

  renderStatusTicker();
}

export function deactivate(): void {
  // Cleaned up via context.subscriptions
}
