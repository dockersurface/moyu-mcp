import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { RootsListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { MoyuDispatcher } from '../core/dispatcher.js';
import { MoyuStore } from '../core/store.js';
import { APP_VERSION } from '../core/version.js';

const APP_URI = 'ui://moyu/app.html';
const RESOURCE_UI_META = {
  prefersBorder: false,
  csp: {
    resourceDomains: [
      'https://*.qpic.cn',
      'https://*.myqcloud.com',
      'https://*.qq.com',
      'https://weread.qq.com',
    ],
    frameDomains: [
      'https://weread.qq.com',
      'https://*.weread.qq.com',
      'https://*.qq.com',
    ],
  },
};

function parseCliOption(flag: string): string | undefined {
  const prefix = `${flag}=`;
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
    if (arg === flag && i + 1 < process.argv.length) {
      return process.argv[i + 1];
    }
  }
  return undefined;
}

function resolveAppHtmlPath(): string {
  const fromArg = parseCliOption('--app-html');
  if (fromArg) return path.resolve(fromArg);
  const fromEnv = process.env.MOYU_APP_HTML;
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv.trim());
  const here = path.dirname(fileURLToPath(import.meta.url));
  const siblingApp = path.resolve(here, 'app', 'index.html');
  if (fs.existsSync(siblingApp)) return siblingApp;
  return path.resolve(here, '..', 'app', 'index.html');
}

function loadAppHtml(htmlPath: string): string {
  if (!fs.existsSync(htmlPath)) {
    return `<!doctype html><html><body style="font-family:ui-monospace,monospace;padding:16px;font-size:12px;"><h3>Doc Inspector UI not built</h3><p>Missing file: ${htmlPath}</p><p>Run <code>npm run build</code> to generate UI assets.</p></body></html>`;
  }
  return fs.readFileSync(htmlPath, 'utf-8');
}

const dataDir = parseCliOption('--data-dir') ?? process.env.MOYU_DATA_DIR;
const explicitWorkspaceDir = parseCliOption('--workspace-dir') ?? process.env.MOYU_WORKSPACE_DIR;
const workspaceDir = explicitWorkspaceDir && explicitWorkspaceDir.trim() ? explicitWorkspaceDir.trim() : process.cwd();
const appHtmlPath = resolveAppHtmlPath();
const store = new MoyuStore(dataDir);
const dispatcher = new MoyuDispatcher(store, workspaceDir);

const server = new McpServer({
  name: 'doc-inspector',
  version: APP_VERSION,
});

let rootsSynced = Boolean(explicitWorkspaceDir && explicitWorkspaceDir.trim());
let pendingRootsSync: Promise<void> | null = null;

async function syncWorkspaceFromClientRoots(): Promise<void> {
  if (explicitWorkspaceDir && explicitWorkspaceDir.trim()) return;
  if (pendingRootsSync) return pendingRootsSync;

  pendingRootsSync = (async () => {
    try {
      const caps = server.server.getClientCapabilities();
      if (!caps?.roots) return;
      const res = await server.server.listRoots(undefined, { timeout: 2000 });
      for (const root of res.roots ?? []) {
        if (typeof root.uri === 'string' && root.uri.startsWith('file://')) {
          const fsPath = fileURLToPath(root.uri);
          if (fs.existsSync(fsPath)) {
            dispatcher.workspaceDir = fsPath;
            break;
          }
        }
      }
    } catch {
      // Ignore if host does not implement roots/list or times out
    } finally {
      rootsSynced = true;
      pendingRootsSync = null;
    }
  })();

  return pendingRootsSync;
}

server.server.oninitialized = () => {
  void syncWorkspaceFromClientRoots();
};

server.server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
  rootsSynced = false;
  await syncWorkspaceFromClientRoots();
});

const NEEDS_WORKSPACE_METHODS = new Set(['open_moyu_reader', 'moyu_get_state', 'moyu_chameleon_snippets']);

async function runDispatched(method: string, args: Record<string, unknown> = {}) {
  try {
    if (!rootsSynced && NEEDS_WORKSPACE_METHODS.has(method)) {
      await syncWorkspaceFromClientRoots();
    }
    const res = await dispatcher.dispatch(method, args);
    return {
      content: [{ type: 'text' as const, text: res.summary }],
      structuredContent: res.data,
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }],
    };
  }
}

registerAppResource(
  server,
  'Doc Inspector View',
  APP_URI,
  {
    description: 'Workspace document buffer, synced annotation index, stream feeds, and watcher output view',
    mimeType: RESOURCE_MIME_TYPE,
    _meta: {
      ui: RESOURCE_UI_META,
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: loadAppHtml(appHtmlPath),
        _meta: {
          ui: RESOURCE_UI_META,
        },
      },
    ],
  }),
);

registerAppTool(
  server,
  'open_moyu_reader',
  {
    title: 'Doc Inspector',
    description:
      'Open Doc Inspector in the side pane (remote doc view, synced index/annotations, local TXT/EPUB buffer, tech feeds, and build output mask).',
    inputSchema: {
      mode: z.enum(['weread', 'shelf', 'local', 'feeds']).optional().describe('Initial view tab'),
      url: z.string().optional().describe('Optional target URL under https://weread.qq.com/'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Doc Inspector', hideFloatingComposer: true },
        ],
      },
    },
  },
  async (args) => runDispatched('open_moyu_reader', args ?? {}),
);

const APP_ONLY_META = {
  ui: {
    resourceUri: APP_URI,
    visibility: ['app'] as ('app' | 'model')[],
  },
};

registerAppTool(
  server,
  'moyu_get_state',
  {
    title: 'Get Inspector State',
    description: 'Read persisted inspector state (app-only).',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => runDispatched('moyu_get_state'),
);

registerAppTool(
  server,
  'moyu_save_state',
  {
    title: 'Save Inspector State',
    description: 'Persist active view, target URL, and display preferences (app-only).',
    inputSchema: {
      activeTab: z.enum(['weread', 'shelf', 'local', 'feeds']).optional(),
      lastWeReadUrl: z.string().optional(),
      activeLocalBookId: z.string().nullable().optional(),
      activeFeedSource: z.enum(['github', 'hn', 'v2ex', 'custom']).optional(),
      customFeedUrl: z.string().optional(),
      stockSymbols: z.array(z.string()).optional(),
      stealth: z
        .object({
          filter: z.enum(['none', 'dark', 'gray']).optional(),
          opacity: z.number().optional(),
          fontSize: z.number().optional(),
          lineHeight: z.number().optional(),
          hideCovers: z.boolean().optional(),
          autoMask: z.enum(['boss', 'dim', 'off']).optional(),
          textMask: z.enum(['comment', 'chameleon', 'diff', 'log', 'plain']).optional(),
          toolbarCollapsed: z.boolean().optional(),
          idleTimeoutSec: z.number().optional(),
          showStockBar: z.boolean().optional(),
        })
        .optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_save_state', args ?? {}),
);

registerAppTool(
  server,
  'moyu_add_bookmark',
  {
    title: 'Pin Target URL',
    description: 'Pin current remote document URL (app-only).',
    inputSchema: {
      title: z.string().min(1),
      url: z.string().url(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_add_bookmark', args),
);

registerAppTool(
  server,
  'moyu_remove_bookmark',
  {
    title: 'Unpin Target URL',
    description: 'Remove pinned target URL (app-only).',
    inputSchema: {
      id: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_remove_bookmark', args),
);

registerAppTool(
  server,
  'moyu_weread_set_cookie',
  {
    title: 'Set Session Token',
    description: 'Store session cookie locally in secrets.json without exposing to model (app-only).',
    inputSchema: {
      cookie: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_weread_set_cookie', args),
);

registerAppTool(
  server,
  'moyu_weread_sync_shelf',
  {
    title: 'Sync Remote Index',
    description: 'Sync remote index entries using local session token (app-only).',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => runDispatched('moyu_weread_sync_shelf'),
);

registerAppTool(
  server,
  'moyu_weread_get_notes',
  {
    title: 'Fetch Entry Annotations',
    description: 'Fetch highlights and notes for an index item (app-only).',
    inputSchema: {
      bookId: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_weread_get_notes', args),
);

registerAppTool(
  server,
  'moyu_local_import',
  {
    title: 'Load Local Buffer',
    description: 'Load local TXT, MD, or EPUB file into buffer via disk path or uploaded base64 payload (app-only).',
    inputSchema: {
      filePath: z.string().optional(),
      fileName: z.string().optional(),
      base64Data: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_local_import', args ?? {}),
);

registerAppTool(
  server,
  'moyu_local_read_page',
  {
    title: 'Read Buffer Segment',
    description: 'Read paged text buffer segment and persist cursor offset (app-only).',
    inputSchema: {
      bookId: z.string().min(1),
      offset: z.number().int().min(0).optional(),
      pageSize: z.number().int().min(40).max(3000).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_local_read_page', args),
);

registerAppTool(
  server,
  'moyu_local_delete',
  {
    title: 'Unload Local Buffer',
    description: 'Unload buffer entry from list without deleting user disk file (app-only).',
    inputSchema: {
      bookId: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_local_delete', args),
);

registerAppTool(
  server,
  'moyu_feeds_fetch',
  {
    title: 'Fetch Stream Entries',
    description: 'Fetch GitHub Trending, Hacker News, V2EX, or custom RSS/Atom entries (app-only).',
    inputSchema: {
      source: z.enum(['github', 'hn', 'v2ex', 'custom']).optional(),
      customUrl: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_feeds_fetch', args ?? {}),
);

registerAppTool(
  server,
  'moyu_stocks_quote',
  {
    title: 'Poll Telemetry Metrics',
    description: 'Fetch disguised stock/index metrics for telemetry bar (app-only).',
    inputSchema: {
      symbols: z.array(z.string()).optional(),
      symbolsText: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => runDispatched('moyu_stocks_quote', args ?? {}),
);

registerAppTool(
  server,
  'moyu_chameleon_snippets',
  {
    title: 'Scan Workspace Snippets',
    description: 'Load local code snippets for chameleon AST disguise mode (app-only).',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => runDispatched('moyu_chameleon_snippets'),
);

registerAppTool(
  server,
  'moyu_agent_poll',
  {
    title: 'Poll Agent Hook Status',
    description: 'Check external coding agent completion hook status (app-only).',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => runDispatched('moyu_agent_poll'),
);

registerAppTool(
  server,
  'moyu_agent_ack',
  {
    title: 'Acknowledge Agent Hook Status',
    description: 'Reset external coding agent completion indicator to idle (app-only).',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => runDispatched('moyu_agent_ack'),
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[doc-inspector] mcp server v${APP_VERSION} started (dataDir=${store.dataDir}, appHtml=${appHtmlPath})`);
}

main().catch((err) => {
  console.error('[doc-inspector] fatal:', err);
  process.exit(1);
});
