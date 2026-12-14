import { scanWorkspaceSnippets } from './chameleon.js';
import { fetchFeedItems } from './feeds.js';
import { importLocalBook, importUploadedLocalBook, readLocalBookPage } from './localBook.js';
import { MoyuStore } from './store.js';
import { fetchStockMetrics } from './stocks.js';
import type { FeedSourceId, MoyuState, StealthConfig } from './types.js';
import { getWeReadBookNotes, syncWeReadShelf } from './weread.js';

export interface CoreCallResult {
  summary: string;
  data: Record<string, unknown>;
}

export class MoyuDispatcher {
  public readonly store: MoyuStore;
  public workspaceDir: string;

  constructor(store: MoyuStore, workspaceDir?: string) {
    this.store = store;
    this.workspaceDir = workspaceDir ?? process.cwd();
  }

  public getBootstrapPayload(): Record<string, unknown> {
    return {
      state: this.store.reloadFromDisk(),
      hasWeReadCookie: this.store.hasWeReadCookie(),
      agentStatus: this.store.getAgentStatus(),
      chameleonSnippets: scanWorkspaceSnippets(this.workspaceDir),
    };
  }

  public async dispatch(method: string, args: Record<string, unknown> = {}): Promise<CoreCallResult> {
    switch (method) {
      case 'open_moyu_reader': {
        const patch: Partial<MoyuState> = {};
        if (typeof args.mode === 'string' && ['weread', 'shelf', 'local', 'feeds'].includes(args.mode)) {
          patch.activeTab = args.mode as MoyuState['activeTab'];
        }
        if (typeof args.url === 'string' && args.url.startsWith('https://weread.qq.com/')) {
          patch.lastWeReadUrl = args.url;
        }
        if (Object.keys(patch).length > 0) {
          this.store.updateState(patch);
        }
        return {
          summary: 'Doc Inspector opened.',
          data: this.getBootstrapPayload(),
        };
      }

      case 'moyu_get_state': {
        return {
          summary: 'ok',
          data: this.getBootstrapPayload(),
        };
      }

      case 'moyu_save_state': {
        const state = this.store.updateState(
          args as Partial<MoyuState> & { stealth?: Partial<StealthConfig> },
        );
        return {
          summary: 'saved',
          data: {
            state,
            hasWeReadCookie: this.store.hasWeReadCookie(),
            agentStatus: this.store.getAgentStatus(),
          },
        };
      }

      case 'moyu_add_bookmark': {
        const title = String(args.title ?? '').trim();
        const url = String(args.url ?? '').trim();
        if (!url.startsWith('https://weread.qq.com/')) {
          throw new Error('Only https://weread.qq.com/ URLs are supported.');
        }
        const state = this.store.addBookmark(title || 'ref', url);
        return { summary: 'pinned', data: { state } };
      }

      case 'moyu_remove_bookmark': {
        const id = String(args.id ?? '').trim();
        const state = this.store.removeBookmark(id);
        return { summary: 'removed', data: { state } };
      }

      case 'moyu_weread_set_cookie': {
        const cookie = String(args.cookie ?? '');
        const hasWeReadCookie = this.store.setWeReadCookie(cookie);
        return {
          summary: hasWeReadCookie ? 'token saved' : 'token cleared',
          data: { hasWeReadCookie },
        };
      }

      case 'moyu_weread_sync_shelf': {
        const cookie = this.store.getWeReadCookie();
        if (!cookie) {
          throw new Error('No auth cookie configured. Open CFG -> Auth in INDEX view.');
        }
        const books = await syncWeReadShelf(cookie);
        const state = this.store.updateState({
          cachedShelf: books,
          lastShelfSyncAt: Date.now(),
        });
        return {
          summary: `synced ${books.length} items`,
          data: { books, state, hasWeReadCookie: true },
        };
      }

      case 'moyu_weread_get_notes': {
        const cookie = this.store.getWeReadCookie();
        if (!cookie) {
          throw new Error('No auth cookie configured.');
        }
        const bookId = String(args.bookId ?? '');
        const notes = await getWeReadBookNotes(cookie, bookId);
        return {
          summary: `loaded ${notes.totalBookmarks} marks, ${notes.totalReviews} notes`,
          data: { notes },
        };
      }

      case 'moyu_local_import': {
        const fileName = typeof args.fileName === 'string' ? args.fileName.trim() : '';
        const base64Data = typeof args.base64Data === 'string' ? args.base64Data.trim() : '';
        const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : '';
        if (!filePath && !(fileName && base64Data)) {
          throw new Error('Provide either filePath or { fileName, base64Data }.');
        }
        const meta =
          fileName && base64Data
            ? importUploadedLocalBook(fileName, base64Data, this.store.booksCacheDir)
            : importLocalBook(filePath, this.store.booksCacheDir);
        const state = this.store.upsertLocalBook(meta);
        return {
          summary: `loaded ${meta.title} (${meta.chapters.length} sections)`,
          data: { book: meta, state },
        };
      }

      case 'moyu_local_read_page': {
        const bookId = String(args.bookId ?? '');
        const book = this.store.getLocalBook(bookId);
        if (!book) {
          throw new Error('Buffer entry not found. Please reload file path.');
        }
        const targetOffset = typeof args.offset === 'number' ? args.offset : book.offset;
        const pageSize = typeof args.pageSize === 'number' ? args.pageSize : 700;
        const page = readLocalBookPage(book, targetOffset, pageSize);
        this.store.updateLocalBookOffset(bookId, page.offset);
        return {
          summary: `${page.title} ${page.progressPercent}%`,
          data: { page, state: this.store.getPublicState() },
        };
      }

      case 'moyu_local_delete': {
        const bookId = String(args.bookId ?? '');
        const state = this.store.deleteLocalBook(bookId);
        return { summary: 'unloaded', data: { state } };
      }

      case 'moyu_feeds_fetch': {
        const current = this.store.getPublicState();
        const source = (args.source as FeedSourceId | undefined) ?? current.activeFeedSource;
        const customUrl = typeof args.customUrl === 'string' ? args.customUrl : current.customFeedUrl;
        const items = await fetchFeedItems(source, customUrl);
        const state = this.store.updateState({
          activeFeedSource: source,
          customFeedUrl: customUrl,
          cachedFeeds: items,
        });
        return {
          summary: `loaded ${items.length} feed entries`,
          data: { items, state },
        };
      }

      case 'moyu_stocks_quote': {
        const current = this.store.getPublicState();
        const symbols = Array.isArray(args.symbols)
          ? (args.symbols as string[])
          : typeof args.symbolsText === 'string'
            ? args.symbolsText
                .split(/[,;\s]+/)
                .map((s) => s.trim())
                .filter(Boolean)
            : current.stockSymbols;

        const metrics = await fetchStockMetrics(symbols);
        const state = this.store.updateState({
          stockSymbols: symbols,
          cachedStocks: metrics,
        });
        return {
          summary: `updated ${metrics.length} metrics`,
          data: { metrics, state },
        };
      }

      case 'moyu_chameleon_snippets': {
        const snippets = scanWorkspaceSnippets(this.workspaceDir);
        return {
          summary: `scanned ${snippets.length} snippets`,
          data: { chameleonSnippets: snippets },
        };
      }

      case 'moyu_agent_poll': {
        return {
          summary: 'ok',
          data: { agentStatus: this.store.getAgentStatus() },
        };
      }

      case 'moyu_agent_ack': {
        const agentStatus = this.store.setAgentStatus({
          source: 'idle',
          state: 'idle',
          message: '',
          updatedAt: Date.now(),
        });
        return {
          summary: 'acknowledged',
          data: { agentStatus },
        };
      }

      default:
        throw new Error(`Unknown inspector method: ${method}`);
    }
  }
}
