export type ReaderTab = 'weread' | 'shelf' | 'local' | 'feeds';
export type StealthFilter = 'none' | 'dark' | 'gray';
export type AutoMaskMode = 'boss' | 'dim' | 'off';
export type TextMaskMode = 'comment' | 'chameleon' | 'diff' | 'log' | 'plain';
export type FeedSourceId = 'github' | 'hn' | 'v2ex' | 'custom';

export interface StealthConfig {
  filter: StealthFilter;
  opacity: number;
  fontSize: number;
  lineHeight: number;
  hideCovers: boolean;
  autoMask: AutoMaskMode;
  textMask: TextMaskMode;
  toolbarCollapsed: boolean;
  idleTimeoutSec: number;
  showStockBar: boolean;
}

export interface WeReadBookmark {
  id: string;
  title: string;
  url: string;
  addedAt: number;
}

export interface WeReadBookSummary {
  bookId: string;
  title: string;
  author: string;
  cover: string;
  readingProgress: number;
  readUpdateTime: number;
  readerUrl: string;
  searchUrl: string;
}

export interface LocalChapter {
  title: string;
  offset: number;
}

export interface LocalBookMeta {
  id: string;
  title: string;
  filePath: string;
  cachePath?: string;
  format?: 'txt' | 'epub' | 'md';
  encoding: 'utf-8' | 'gb18030';
  totalLength: number;
  offset: number;
  lastReadAt: number;
  chapters: LocalChapter[];
}

export interface LocalTxtPageResult {
  bookId: string;
  title: string;
  text: string;
  offset: number;
  nextOffset: number;
  prevOffset: number;
  totalLength: number;
  progressPercent: number;
  currentChapter: string;
}

export interface FeedItem {
  id: string;
  source: FeedSourceId;
  title: string;
  url: string;
  author?: string;
  meta: string;
  summary: string;
  publishedAt?: string;
}

export interface StockMetric {
  symbol: string;
  name: string;
  price: string;
  changePct: string;
  telemetryKey: string;
  telemetryText: string;
  updatedAt: number;
}

export interface ChameleonSnippet {
  filePath: string;
  startLine: number;
  lines: string[];
}

export interface AgentHookStatus {
  source: string;
  state: 'idle' | 'working' | 'ready';
  message: string;
  updatedAt: number;
}

export interface MoyuState {
  activeTab: ReaderTab;
  lastWeReadUrl: string;
  bookmarks: WeReadBookmark[];
  stealth: StealthConfig;
  localBooks: LocalBookMeta[];
  activeLocalBookId: string | null;
  cachedShelf: WeReadBookSummary[];
  lastShelfSyncAt: number | null;
  activeFeedSource: FeedSourceId;
  customFeedUrl: string;
  cachedFeeds: FeedItem[];
  stockSymbols: string[];
  cachedStocks: StockMetric[];
}

export interface WeReadChapterNote {
  chapterUid: number;
  chapterTitle: string;
  bookmarks: Array<{
    bookmarkId: string;
    markText: string;
    createTime: number;
    style: number;
  }>;
  reviews: Array<{
    reviewId: string;
    abstract: string;
    content: string;
    createTime: number;
  }>;
}

export interface WeReadBookNotesResult {
  bookId: string;
  chapters: WeReadChapterNote[];
  totalBookmarks: number;
  totalReviews: number;
}
