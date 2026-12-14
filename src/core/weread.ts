import crypto from 'node:crypto';
import type { WeReadBookNotesResult, WeReadBookSummary, WeReadChapterNote } from './types.js';

const WEREAD_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://weread.qq.com/web/shelf',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

export function transformBookId(bookId: string): string {
  const md5 = crypto.createHash('md5').update(bookId).digest('hex');
  let result = md5.slice(0, 3);
  const isDigits = /^\d*$/.test(bookId);
  let chunks: string[];

  if (isDigits) {
    result += '32' + md5.slice(-2);
    chunks = [];
    for (let i = 0; i < bookId.length; i += 9) {
      const part = bookId.slice(i, i + 9);
      chunks.push(Number.parseInt(part, 10).toString(16));
    }
  } else {
    result += '42' + md5.slice(-2);
    let hexStr = '';
    for (let i = 0; i < bookId.length; i += 1) {
      hexStr += bookId.charCodeAt(i).toString(16);
    }
    chunks = [hexStr];
  }

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const lenHex = chunk.length.toString(16).padStart(2, '0');
    result += lenHex + chunk;
    if (i < chunks.length - 1) {
      result += 'g';
    }
  }

  if (result.length < 20) {
    result += md5.slice(0, 20 - result.length);
  }

  const tail = crypto.createHash('md5').update(result).digest('hex').slice(0, 3);
  return result + tail;
}

export function buildWeReadBookUrls(bookId: string, title: string): { readerUrl: string; searchUrl: string } {
  return {
    readerUrl: `https://weread.qq.com/web/reader/${transformBookId(bookId)}`,
    searchUrl: `https://weread.qq.com/web/search/books?keyword=${encodeURIComponent(title)}`,
  };
}

function assertAuthResponse(data: Record<string, unknown>, status: number): void {
  const errCode = typeof data.errcode === 'number' ? data.errcode : typeof data.errCode === 'number' ? data.errCode : 0;
  if (status === 401 || status === 403 || errCode === -2012 || errCode === -2010 || errCode === -2013) {
    throw new Error('Session cookie expired or unauthorized. Refresh Cookie from weread.qq.com.');
  }
  if (errCode !== 0) {
    const msg = typeof data.errmsg === 'string' ? data.errmsg : `errcode=${errCode}`;
    throw new Error(`Remote API error: ${msg}`);
  }
}

async function fetchWeReadJson(url: string, cookie: string): Promise<Record<string, unknown>> {
  const cleanCookie = cookie.trim();
  if (!cleanCookie) {
    throw new Error('No session cookie configured.');
  }

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      ...WEREAD_HEADERS,
      Cookie: cleanCookie,
    },
  });

  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    if (res.status === 401 || res.status === 403) {
      throw new Error('Session cookie expired. Refresh Cookie from browser.');
    }
    throw new Error(`Unexpected non-JSON response (HTTP ${res.status}).`);
  }

  assertAuthResponse(json, res.status);
  return json;
}

export async function syncWeReadShelf(cookie: string): Promise<WeReadBookSummary[]> {
  const data = await fetchWeReadJson('https://weread.qq.com/web/shelf/sync', cookie);
  const rawBooks = Array.isArray(data.books) ? (data.books as Array<Record<string, unknown>>) : [];
  const rawProgress = Array.isArray(data.bookProgress)
    ? (data.bookProgress as Array<Record<string, unknown>>)
    : [];

  const progressMap = new Map<string, { progress: number; updateTime: number }>();
  for (const item of rawProgress) {
    const bid = String(item.bookId ?? '');
    if (!bid) continue;
    progressMap.set(bid, {
      progress: typeof item.progress === 'number' ? item.progress : 0,
      updateTime: typeof item.updateTime === 'number' ? item.updateTime : 0,
    });
  }

  const books: WeReadBookSummary[] = rawBooks
    .filter((b) => typeof b.bookId === 'string' && typeof b.title === 'string')
    .map((b) => {
      const bookId = String(b.bookId);
      const title = String(b.title);
      const author = typeof b.author === 'string' ? b.author : 'unknown';
      const cover = typeof b.cover === 'string' ? b.cover : '';
      const prog = progressMap.get(bookId);
      const readingProgress = prog?.progress ?? (typeof b.readingProgress === 'number' ? b.readingProgress : 0);
      const readUpdateTime = prog?.updateTime ?? (typeof b.readUpdateTime === 'number' ? b.readUpdateTime : 0);
      const { readerUrl, searchUrl } = buildWeReadBookUrls(bookId, title);
      return {
        bookId,
        title,
        author,
        cover,
        readingProgress,
        readUpdateTime,
        readerUrl,
        searchUrl,
      };
    });

  books.sort((a, b) => b.readUpdateTime - a.readUpdateTime);
  return books;
}

export async function getWeReadBookNotes(cookie: string, bookId: string): Promise<WeReadBookNotesResult> {
  const [bmRes, revRes] = await Promise.all([
    fetchWeReadJson(`https://weread.qq.com/web/book/bookmarklist?bookId=${encodeURIComponent(bookId)}`, cookie),
    fetchWeReadJson(
      `https://weread.qq.com/web/review/list?bookId=${encodeURIComponent(bookId)}&listType=11&mine=1&synckey=0`,
      cookie,
    ),
  ]);

  const chapterTitleMap = new Map<number, string>();
  const chaptersRaw = Array.isArray(bmRes.chapters) ? (bmRes.chapters as Array<Record<string, unknown>>) : [];
  for (const ch of chaptersRaw) {
    const uid = Number(ch.chapterUid);
    if (Number.isFinite(uid)) {
      chapterTitleMap.set(uid, typeof ch.title === 'string' ? ch.title : `Section ${uid}`);
    }
  }

  const chapterMap = new Map<number, WeReadChapterNote>();
  const ensureChapter = (uid: number, fallbackTitle?: string): WeReadChapterNote => {
    let entry = chapterMap.get(uid);
    if (!entry) {
      entry = {
        chapterUid: uid,
        chapterTitle: chapterTitleMap.get(uid) ?? fallbackTitle ?? (uid > 0 ? `Section ${uid}` : 'General'),
        bookmarks: [],
        reviews: [],
      };
      chapterMap.set(uid, entry);
    }
    return entry;
  };

  const updatedBookmarks = Array.isArray(bmRes.updated) ? (bmRes.updated as Array<Record<string, unknown>>) : [];
  for (const bm of updatedBookmarks) {
    const uid = Number(bm.chapterUid ?? 0);
    const markText = typeof bm.markText === 'string' ? bm.markText.trim() : '';
    if (!markText) continue;
    ensureChapter(uid, typeof bm.chapterName === 'string' ? bm.chapterName : undefined).bookmarks.push({
      bookmarkId: String(bm.bookmarkId ?? `${uid}_${bm.range ?? ''}`),
      markText,
      createTime: typeof bm.createTime === 'number' ? bm.createTime : 0,
      style: typeof bm.style === 'number' ? bm.style : 0,
    });
  }

  const reviewsRaw = Array.isArray(revRes.reviews) ? (revRes.reviews as Array<Record<string, unknown>>) : [];
  let reviewCount = 0;
  for (const item of reviewsRaw) {
    const review = (item.review as Record<string, unknown> | undefined) ?? item;
    const uid = Number(review.chapterUid ?? 0);
    const content = typeof review.content === 'string' ? review.content.trim() : '';
    const abstract = typeof review.abstract === 'string' ? review.abstract.trim() : '';
    if (!content && !abstract) continue;
    reviewCount += 1;
    ensureChapter(uid, typeof review.chapterTitle === 'string' ? review.chapterTitle : undefined).reviews.push({
      reviewId: String(review.reviewId ?? `rev_${reviewCount}`),
      abstract,
      content,
      createTime: typeof review.createTime === 'number' ? review.createTime : 0,
    });
  }

  const chapters = Array.from(chapterMap.values()).sort((a, b) => a.chapterUid - b.chapterUid);
  return {
    bookId,
    chapters,
    totalBookmarks: updatedBookmarks.length,
    totalReviews: reviewCount,
  };
}
