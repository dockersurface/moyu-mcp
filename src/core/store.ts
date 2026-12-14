import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentHookStatus,
  FeedItem,
  LocalBookMeta,
  MoyuState,
  StealthConfig,
  StockMetric,
  WeReadBookmark,
} from './types.js';

interface SecretsFile {
  wereadCookie?: string;
}

const DEFAULT_STEALTH: StealthConfig = {
  filter: 'dark',
  opacity: 0.78,
  fontSize: 12,
  lineHeight: 1.65,
  hideCovers: true,
  autoMask: 'boss',
  textMask: 'comment',
  toolbarCollapsed: true,
  idleTimeoutSec: 45,
  showStockBar: true,
};

const DEFAULT_STOCKS = ['sh000001', 'sz399006', 'hk00700', 'usNVDA'];

function createDefaultState(): MoyuState {
  return {
    activeTab: 'weread',
    lastWeReadUrl: 'https://weread.qq.com/web/shelf',
    bookmarks: [
      {
        id: 'default-shelf',
        title: 'shelf',
        url: 'https://weread.qq.com/web/shelf',
        addedAt: 0,
      },
      {
        id: 'default-home',
        title: 'root',
        url: 'https://weread.qq.com/',
        addedAt: 0,
      },
    ],
    stealth: { ...DEFAULT_STEALTH },
    localBooks: [],
    activeLocalBookId: null,
    cachedShelf: [],
    lastShelfSyncAt: null,
    activeFeedSource: 'github',
    customFeedUrl: '',
    cachedFeeds: [],
    stockSymbols: [...DEFAULT_STOCKS],
    cachedStocks: [],
  };
}

function getFileMtimeMs(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function writeAtomic(filePath: string, data: unknown, mode?: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  const writeOpts: fs.WriteFileOptions =
    mode !== undefined ? { encoding: 'utf-8', mode } : { encoding: 'utf-8' };
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), writeOpts);

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      fs.renameSync(tmpPath, filePath);
      if (mode !== undefined) {
        try {
          fs.chmodSync(filePath, mode);
        } catch {
          // Best-effort on platforms without POSIX chmod semantics
        }
      }
      return;
    } catch (err) {
      lastErr = err;
    }
  }

  try {
    // Fallback direct write on Windows file-lock contention, then clean tmp
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), writeOpts);
    fs.unlinkSync(tmpPath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw lastErr;
  }
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export class MoyuStore {
  public readonly dataDir: string;
  public readonly booksCacheDir: string;
  public readonly statePath: string;
  public readonly secretsPath: string;
  public readonly agentStatusPath: string;
  private state: MoyuState;
  private secrets: SecretsFile;
  private stateMtimeMs = 0;
  private secretsMtimeMs = 0;

  constructor(dataDir?: string) {
    this.dataDir = dataDir && dataDir.trim() ? path.resolve(dataDir) : path.join(os.homedir(), '.moyu-mcp');
    this.booksCacheDir = path.join(this.dataDir, 'books');
    fs.mkdirSync(this.booksCacheDir, { recursive: true });
    this.statePath = path.join(this.dataDir, 'state.json');
    this.secretsPath = path.join(this.dataDir, 'secrets.json');
    this.agentStatusPath = path.join(this.dataDir, 'agent-status.json');
    this.state = this.loadState();
    this.stateMtimeMs = getFileMtimeMs(this.statePath);
    this.secrets = readJsonSafe<SecretsFile>(this.secretsPath) ?? {};
    this.secretsMtimeMs = getFileMtimeMs(this.secretsPath);
  }

  private syncStateIfChanged(): void {
    const diskMtime = getFileMtimeMs(this.statePath);
    if (diskMtime !== this.stateMtimeMs) {
      this.state = this.loadState();
      this.stateMtimeMs = getFileMtimeMs(this.statePath);
    }
  }

  private syncSecretsIfChanged(): void {
    const diskMtime = getFileMtimeMs(this.secretsPath);
    if (diskMtime !== this.secretsMtimeMs) {
      this.secrets = readJsonSafe<SecretsFile>(this.secretsPath) ?? {};
      this.secretsMtimeMs = diskMtime;
    }
  }

  public reloadFromDisk(): MoyuState {
    this.state = this.loadState();
    this.stateMtimeMs = getFileMtimeMs(this.statePath);
    this.secrets = readJsonSafe<SecretsFile>(this.secretsPath) ?? {};
    this.secretsMtimeMs = getFileMtimeMs(this.secretsPath);
    return structuredClone(this.state);
  }

  private loadState(): MoyuState {
    const defaults = createDefaultState();
    const loaded = readJsonSafe<Partial<MoyuState>>(this.statePath);
    if (!loaded) {
      writeAtomic(this.statePath, defaults);
      return defaults;
    }
    return {
      ...defaults,
      ...loaded,
      stealth: {
        ...DEFAULT_STEALTH,
        ...(loaded.stealth ?? {}),
      },
      bookmarks:
        Array.isArray(loaded.bookmarks) && loaded.bookmarks.length > 0
          ? loaded.bookmarks.map((bm) => {
              if (bm.id === 'default-shelf' && bm.addedAt === 0 && bm.title === '我的书架') {
                return { ...bm, title: 'shelf' };
              }
              if (bm.id === 'default-home' && bm.addedAt === 0 && bm.title === '微信读书首页') {
                return { ...bm, title: 'root' };
              }
              return bm;
            })
          : defaults.bookmarks,
      localBooks: Array.isArray(loaded.localBooks) ? loaded.localBooks : [],
      cachedShelf: Array.isArray(loaded.cachedShelf) ? loaded.cachedShelf : [],
      cachedFeeds: Array.isArray(loaded.cachedFeeds) ? loaded.cachedFeeds : [],
      stockSymbols:
        Array.isArray(loaded.stockSymbols) && loaded.stockSymbols.length > 0
          ? loaded.stockSymbols
          : defaults.stockSymbols,
      cachedStocks: Array.isArray(loaded.cachedStocks) ? loaded.cachedStocks : [],
    };
  }

  private saveState(): void {
    writeAtomic(this.statePath, this.state);
    this.stateMtimeMs = getFileMtimeMs(this.statePath);
  }

  public getPublicState(): MoyuState {
    this.syncStateIfChanged();
    return structuredClone(this.state);
  }

  public updateState(
    patch: Partial<
      Pick<
        MoyuState,
        | 'activeTab'
        | 'lastWeReadUrl'
        | 'activeLocalBookId'
        | 'cachedShelf'
        | 'lastShelfSyncAt'
        | 'activeFeedSource'
        | 'customFeedUrl'
        | 'cachedFeeds'
        | 'stockSymbols'
        | 'cachedStocks'
      >
    > & { stealth?: Partial<StealthConfig> },
  ): MoyuState {
    // Reload latest state from disk before patching to prevent multi-host lost updates
    this.state = this.loadState();

    if (patch.activeTab) this.state.activeTab = patch.activeTab;
    if (typeof patch.lastWeReadUrl === 'string' && patch.lastWeReadUrl.startsWith('https://weread.qq.com/')) {
      this.state.lastWeReadUrl = patch.lastWeReadUrl;
    }
    if (patch.activeLocalBookId !== undefined) {
      this.state.activeLocalBookId = patch.activeLocalBookId;
    }
    if (Array.isArray(patch.cachedShelf)) {
      this.state.cachedShelf = patch.cachedShelf;
    }
    if (patch.lastShelfSyncAt !== undefined) {
      this.state.lastShelfSyncAt = patch.lastShelfSyncAt;
    }
    if (patch.activeFeedSource) {
      this.state.activeFeedSource = patch.activeFeedSource;
    }
    if (typeof patch.customFeedUrl === 'string') {
      this.state.customFeedUrl = patch.customFeedUrl.trim();
    }
    if (Array.isArray(patch.cachedFeeds)) {
      this.state.cachedFeeds = patch.cachedFeeds as FeedItem[];
    }
    if (Array.isArray(patch.stockSymbols)) {
      this.state.stockSymbols = patch.stockSymbols
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, 12);
    }
    if (Array.isArray(patch.cachedStocks)) {
      this.state.cachedStocks = patch.cachedStocks as StockMetric[];
    }
    if (patch.stealth) {
      this.state.stealth = {
        ...this.state.stealth,
        ...patch.stealth,
        opacity: clampNumber(patch.stealth.opacity ?? this.state.stealth.opacity, 0.25, 1),
        fontSize: clampNumber(patch.stealth.fontSize ?? this.state.stealth.fontSize, 11, 22),
        lineHeight: clampNumber(patch.stealth.lineHeight ?? this.state.stealth.lineHeight, 1.3, 2.4),
        idleTimeoutSec: clampNumber(patch.stealth.idleTimeoutSec ?? this.state.stealth.idleTimeoutSec, 0, 600),
      };
    }
    this.saveState();
    return structuredClone(this.state);
  }

  public addBookmark(title: string, url: string): MoyuState {
    this.state = this.loadState();
    const cleanUrl = url.trim();
    const cleanTitle = title.trim() || 'ref';
    const existing = this.state.bookmarks.find((b) => b.url === cleanUrl);
    if (existing) {
      existing.title = cleanTitle;
      existing.addedAt = Date.now();
    } else {
      const bm: WeReadBookmark = {
        id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: cleanTitle,
        url: cleanUrl,
        addedAt: Date.now(),
      };
      this.state.bookmarks.unshift(bm);
    }
    this.state.lastWeReadUrl = cleanUrl;
    this.saveState();
    return structuredClone(this.state);
  }

  public removeBookmark(id: string): MoyuState {
    this.state = this.loadState();
    this.state.bookmarks = this.state.bookmarks.filter((b) => b.id !== id);
    this.saveState();
    return structuredClone(this.state);
  }

  public upsertLocalBook(book: LocalBookMeta): MoyuState {
    this.state = this.loadState();
    const idx = this.state.localBooks.findIndex((b) => b.filePath === book.filePath || b.id === book.id);
    if (idx >= 0) {
      const prevOffset = this.state.localBooks[idx].offset;
      this.state.localBooks[idx] = {
        ...book,
        id: this.state.localBooks[idx].id,
        offset: Math.min(prevOffset, Math.max(0, book.totalLength - 1)),
      };
      this.state.activeLocalBookId = this.state.localBooks[idx].id;
    } else {
      this.state.localBooks.unshift(book);
      this.state.activeLocalBookId = book.id;
    }
    this.saveState();
    return structuredClone(this.state);
  }

  public updateLocalBookOffset(bookId: string, offset: number): LocalBookMeta | null {
    this.state = this.loadState();
    const found = this.state.localBooks.find((b) => b.id === bookId);
    if (!found) return null;
    found.offset = Math.max(0, Math.min(offset, Math.max(0, found.totalLength - 1)));
    found.lastReadAt = Date.now();
    this.state.activeLocalBookId = found.id;
    this.saveState();
    return structuredClone(found);
  }

  public getLocalBook(bookId: string): LocalBookMeta | null {
    this.syncStateIfChanged();
    const found = this.state.localBooks.find((b) => b.id === bookId);
    return found ? structuredClone(found) : null;
  }

  public deleteLocalBook(bookId: string): MoyuState {
    this.state = this.loadState();
    const target = this.state.localBooks.find((b) => b.id === bookId);
    if (target?.cachePath && fs.existsSync(target.cachePath)) {
      try {
        fs.unlinkSync(target.cachePath);
      } catch {
        // ignore cache cleanup error
      }
    }
    // If file was uploaded into internal uploads cache dir, clean it up as well
    const uploadsDir = path.join(this.booksCacheDir, 'uploads');
    if (target?.filePath && target.filePath.startsWith(uploadsDir) && fs.existsSync(target.filePath)) {
      try {
        fs.unlinkSync(target.filePath);
      } catch {
        // ignore upload cleanup error
      }
    }
    this.state.localBooks = this.state.localBooks.filter((b) => b.id !== bookId);
    if (this.state.activeLocalBookId === bookId) {
      this.state.activeLocalBookId = this.state.localBooks[0]?.id ?? null;
    }
    this.saveState();
    return structuredClone(this.state);
  }

  public hasWeReadCookie(): boolean {
    this.syncSecretsIfChanged();
    return Boolean(this.secrets.wereadCookie && this.secrets.wereadCookie.trim().length > 0);
  }

  public getWeReadCookie(): string {
    this.syncSecretsIfChanged();
    return this.secrets.wereadCookie ?? '';
  }

  public setWeReadCookie(cookie: string): boolean {
    this.secrets = readJsonSafe<SecretsFile>(this.secretsPath) ?? {};
    const trimmed = cookie.trim();
    if (!trimmed) {
      delete this.secrets.wereadCookie;
    } else {
      this.secrets.wereadCookie = trimmed;
    }
    writeAtomic(this.secretsPath, this.secrets, 0o600);
    this.secretsMtimeMs = getFileMtimeMs(this.secretsPath);
    return Boolean(this.secrets.wereadCookie && this.secrets.wereadCookie.trim().length > 0);
  }

  public getAgentStatus(): AgentHookStatus {
    const loaded = readJsonSafe<AgentHookStatus>(this.agentStatusPath);
    if (!loaded) {
      return {
        source: 'idle',
        state: 'idle',
        message: '',
        updatedAt: 0,
      };
    }
    return loaded;
  }

  public setAgentStatus(status: AgentHookStatus): AgentHookStatus {
    writeAtomic(this.agentStatusPath, status);
    return status;
  }
}

function clampNumber(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, val));
}
