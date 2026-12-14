declare module 'vscode' {
  export interface Disposable {
    dispose(): void;
  }

  export class Uri {
    readonly fsPath: string;
    static file(path: string): Uri;
    static parse(value: string): Uri;
  }

  export interface ExtensionContext {
    readonly extensionPath: string;
    readonly globalStorageUri: Uri;
    readonly subscriptions: Disposable[];
  }

  export interface Webview {
    options: {
      enableScripts?: boolean;
      localResourceRoots?: readonly Uri[];
    };
    html: string;
    postMessage(message: unknown): Thenable<boolean>;
    onDidReceiveMessage(listener: (e: unknown) => unknown): Disposable;
  }

  export interface WebviewView {
    readonly webview: Webview;
    show?(preserveFocus?: boolean): void;
  }

  export interface WebviewViewProvider {
    resolveWebviewView(webviewView: WebviewView): void | Thenable<void>;
  }

  export enum StatusBarAlignment {
    Left = 1,
    Right = 2,
  }

  export interface StatusBarItem extends Disposable {
    text: string;
    tooltip: string | undefined;
    command: string | undefined;
    show(): void;
    hide(): void;
  }

  export namespace window {
    export function registerWebviewViewProvider(
      viewId: string,
      provider: WebviewViewProvider,
      options?: { webviewOptions?: { retainContextWhenHidden?: boolean } },
    ): Disposable;
    export function createStatusBarItem(alignment?: StatusBarAlignment, priority?: number): StatusBarItem;
    export function showOpenDialog(options: {
      canSelectMany?: boolean;
      openLabel?: string;
      filters?: Record<string, string[]>;
    }): Thenable<Uri[] | undefined>;
    export function showInformationMessage(message: string): Thenable<string | undefined>;
    export function showErrorMessage(message: string): Thenable<string | undefined>;
  }

  export namespace commands {
    export function registerCommand(command: string, callback: (...args: unknown[]) => unknown): Disposable;
    export function executeCommand(command: string, ...rest: unknown[]): Thenable<unknown>;
  }

  export namespace workspace {
    export const workspaceFolders: ReadonlyArray<{ readonly uri: Uri; readonly name: string }> | undefined;
  }

  export namespace env {
    export function openExternal(target: Uri): Thenable<boolean>;
  }
}
