import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { APP_VERSION } from '../core/version';

declare global {
  interface Window {
    acquireVsCodeApi?: () => {
      postMessage: (msg: unknown) => void;
      getState: () => unknown;
      setState: (state: unknown) => void;
    };
  }
}

export type HostTransportKind = 'mcp' | 'vscode' | 'http';

export interface HostBridge {
  readonly kind: HostTransportKind;
  readonly canOpenExternalLinks: boolean;
  connect(onPushPayload: (payload: Record<string, unknown>) => void): Promise<void>;
  callTool<T extends Record<string, unknown>>(name: string, args?: Record<string, unknown>): Promise<T>;
  openLink(url: string): Promise<void>;
  pickLocalFile?(): Promise<Record<string, unknown> | null>;
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function applyVsCodeThemeVariables(): void {
  const style = getComputedStyle(document.documentElement);
  const editorBg = style.getPropertyValue('--vscode-editor-background').trim();
  const sideBarBg = style.getPropertyValue('--vscode-sideBar-background').trim() || editorBg;
  const widgetBg = style.getPropertyValue('--vscode-editorWidget-background').trim() || sideBarBg;
  const editorFg = style.getPropertyValue('--vscode-editor-foreground').trim();
  const descFg = style.getPropertyValue('--vscode-descriptionForeground').trim();
  const border =
    style.getPropertyValue('--vscode-panel-border').trim() ||
    style.getPropertyValue('--vscode-widget-border').trim();

  const root = document.documentElement.style;
  if (editorBg) root.setProperty('--color-background-primary', editorBg);
  if (sideBarBg) root.setProperty('--color-background-secondary', sideBarBg);
  if (widgetBg) root.setProperty('--color-background-tertiary', widgetBg);
  if (editorFg) root.setProperty('--color-text-primary', editorFg);
  if (descFg) root.setProperty('--color-text-secondary', descFg);
  if (border) root.setProperty('--color-border-primary', border);
}

class VsCodeHostBridge implements HostBridge {
  public readonly kind: HostTransportKind = 'vscode';
  public readonly canOpenExternalLinks = true;
  private readonly vscode = window.acquireVsCodeApi!();
  private seq = 1;
  private readonly pending = new Map<
    number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();

  public async connect(onPushPayload: (payload: Record<string, unknown>) => void): Promise<void> {
    applyVsCodeThemeVariables();
    const observer = new MutationObserver(() => applyVsCodeThemeVariables());
    observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-kind'] });

    window.addEventListener('message', (ev) => {
      const msg = ev.data as
        | {
            type?: string;
            id?: number;
            ok?: boolean;
            data?: Record<string, unknown>;
            error?: string;
            payload?: Record<string, unknown>;
          }
        | undefined;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'moyu-rpc-result' && typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.data ?? {});
        } else {
          entry.reject(new Error(msg.error ?? 'Extension host RPC failed'));
        }
      } else if (msg.type === 'moyu-push' && msg.payload) {
        onPushPayload(msg.payload);
      }
    });
  }

  public callTool<T extends Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const id = this.seq++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (data) => resolve(data as T),
        reject,
      });
      this.vscode.postMessage({ type: 'moyu-rpc', id, name, args });
    });
  }

  public async pickLocalFile(): Promise<Record<string, unknown> | null> {
    const id = this.seq++;
    const res = await new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.vscode.postMessage({ type: 'moyu-pick-local-file', id });
    });
    return res.cancelled ? null : res;
  }

  public async openLink(url: string): Promise<void> {
    if (!isSafeHttpUrl(url)) return;
    this.vscode.postMessage({ type: 'moyu-open-link', url: url.trim() });
  }
}

class HttpHostBridge implements HostBridge {
  public readonly kind: HostTransportKind = 'http';
  public readonly canOpenExternalLinks = true;

  private getRpcToken(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="moyu-rpc-token"]')?.content ?? '';
  }

  public async connect(_onPushPayload: (payload: Record<string, unknown>) => void): Promise<void> {
    // Direct local HTTP mode requires no handshake
  }

  public async callTool<T extends Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    const token = this.getRpcToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers['X-Moyu-Token'] = token;
    }
    const res = await fetch('/api/rpc', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name, args }),
    });
    const json = (await res.json()) as { ok: boolean; data?: T; error?: string };
    if (!res.ok || !json.ok) {
      throw new Error(json.error ?? `HTTP ${res.status}`);
    }
    return (json.data ?? {}) as T;
  }

  public async openLink(url: string): Promise<void> {
    if (!isSafeHttpUrl(url)) return;
    window.open(url.trim(), '_blank', 'noopener,noreferrer');
  }
}

class McpAppHostBridge implements HostBridge {
  public readonly kind: HostTransportKind = 'mcp';
  private readonly app = new App({ name: 'Doc Inspector', version: APP_VERSION }, {});

  public get canOpenExternalLinks(): boolean {
    return Boolean(this.app.getHostCapabilities()?.openLinks);
  }

  public async connect(onPushPayload: (payload: Record<string, unknown>) => void): Promise<void> {
    this.app.ontoolinput = () => {
      // Wait for ontoolresult or bootstrap call
    };
    this.app.ontoolresult = (result) => {
      const payload = result.structuredContent as Record<string, unknown> | undefined;
      if (payload) {
        onPushPayload(payload);
      }
    };
    this.app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };

    await this.app.connect();
    const ctx = this.app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  }

  public async callTool<T extends Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    const res = await this.app.callServerTool({ name, arguments: args });
    if (res.isError) {
      const firstText = res.content?.find((c) => c.type === 'text')?.text ?? 'Tool request failed';
      throw new Error(firstText);
    }
    return (res.structuredContent ?? {}) as T;
  }

  public async openLink(url: string): Promise<void> {
    if (!isSafeHttpUrl(url)) return;
    await this.app.openLink({ url: url.trim() });
  }
}

export function createHostBridge(): HostBridge {
  if (typeof window.acquireVsCodeApi === 'function') {
    return new VsCodeHostBridge();
  }
  const params = new URLSearchParams(window.location.search);
  if (params.get('transport') === 'http') {
    return new HttpHostBridge();
  }
  return new McpAppHostBridge();
}
