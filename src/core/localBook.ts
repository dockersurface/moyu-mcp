import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEpubFile } from './epub.js';
import type { LocalBookMeta, LocalChapter, LocalTxtPageResult } from './types.js';

const MAX_BOOK_BYTES = 80 * 1024 * 1024;
const CHAPTER_RE =
  /^\s*(第[0-9一二三四五六七八九十百千万零两]+[章节回卷集部篇][^\r\n]{0,40}|Chapter\s+\d+[^\r\n]{0,40}|#{1,3}\s+[^\r\n]{1,50})/gm;

interface MemoryTextCacheEntry {
  bookId: string;
  sourceMtimeMs: number;
  text: string;
}

// Bounded 2-book in-memory LRU cache for instant O(1) page turns even on large TXT/EPUB buffers
const memoryCache: MemoryTextCacheEntry[] = [];

function getSourceMtimeMs(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function rememberBookText(bookId: string, sourceMtimeMs: number, text: string): void {
  const existingIdx = memoryCache.findIndex((e) => e.bookId === bookId);
  if (existingIdx >= 0) {
    memoryCache.splice(existingIdx, 1);
  }
  memoryCache.unshift({ bookId, sourceMtimeMs, text });
  if (memoryCache.length > 2) {
    memoryCache.pop();
  }
}

function getCachedBookText(bookId: string, sourceMtimeMs: number): string | null {
  const idx = memoryCache.findIndex((e) => e.bookId === bookId && e.sourceMtimeMs === sourceMtimeMs);
  if (idx < 0) return null;
  const hit = memoryCache[idx];
  if (idx > 0) {
    memoryCache.splice(idx, 1);
    memoryCache.unshift(hit);
  }
  return hit.text;
}

function decodeTxtBuffer(buf: Buffer): { text: string; encoding: 'utf-8' | 'gb18030' } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { text: text.replace(/^\uFEFF/, ''), encoding: 'utf-8' };
  } catch {
    const text = new TextDecoder('gb18030').decode(buf);
    return { text: text.replace(/^\uFEFF/, ''), encoding: 'gb18030' };
  }
}

function normalizeNewlines(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function extractChapters(text: string): LocalChapter[] {
  const chapters: LocalChapter[] = [];
  CHAPTER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CHAPTER_RE.exec(text)) !== null) {
    chapters.push({
      title: match[1].replace(/^#{1,3}\s+/, '').trim(),
      offset: match.index,
    });
    if (chapters.length >= 5000) break;
  }
  return chapters;
}

export function importLocalBook(inputPath: string, cacheDir?: string, titleOverride?: string): LocalBookMeta {
  const resolved = path.resolve(inputPath.trim().replace(/^["']|["']$/g, ''));
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`Not a regular file: ${resolved}`);
  }
  if (stat.size > MAX_BOOK_BYTES) {
    throw new Error(`File exceeds 80 MiB limit: ${resolved}`);
  }

  const ext = path.extname(resolved).toLowerCase();
  const hash = crypto.createHash('md5').update(resolved).digest('hex').slice(0, 12);
  const targetCacheDir = cacheDir ?? path.join(os.tmpdir(), 'moyu-mcp-books');
  fs.mkdirSync(targetCacheDir, { recursive: true });

  if (ext === '.epub') {
    const parsed = parseEpubFile(resolved);
    const id = `epub_${hash}`;
    const cachePath = path.join(targetCacheDir, `${id}.txt`);
    fs.writeFileSync(cachePath, parsed.fullText, 'utf-8');
    rememberBookText(id, stat.mtimeMs, parsed.fullText);

    return {
      id,
      title: titleOverride?.trim() || parsed.title,
      filePath: resolved,
      cachePath,
      format: 'epub',
      encoding: 'utf-8',
      totalLength: parsed.fullText.length,
      offset: 0,
      lastReadAt: Date.now(),
      chapters: parsed.chapters,
    };
  }

  const buf = fs.readFileSync(resolved);
  const decoded = decodeTxtBuffer(buf);
  const text = normalizeNewlines(decoded.text);
  const chapters = extractChapters(text);
  const id = `txt_${hash}`;
  const cachePath = path.join(targetCacheDir, `${id}.txt`);
  fs.writeFileSync(cachePath, text, 'utf-8');
  rememberBookText(id, stat.mtimeMs, text);

  const fallbackTitle = path.basename(resolved, path.extname(resolved)) || path.basename(resolved);
  const title = titleOverride?.trim() || fallbackTitle;

  return {
    id,
    title,
    filePath: resolved,
    cachePath,
    format: ext === '.md' ? 'md' : 'txt',
    encoding: decoded.encoding,
    totalLength: text.length,
    offset: 0,
    lastReadAt: Date.now(),
    chapters,
  };
}

export function importUploadedLocalBook(fileName: string, base64Data: string, cacheDir: string): LocalBookMeta {
  const rawName = path.basename(fileName.trim());
  const ext = path.extname(rawName).toLowerCase();
  if (!['.epub', '.txt', '.md'].includes(ext)) {
    throw new Error(`Unsupported file extension (${ext || 'none'}). Only .epub, .txt, and .md are supported.`);
  }
  const buf = Buffer.from(base64Data, 'base64');
  if (buf.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buf.length > MAX_BOOK_BYTES) {
    throw new Error('Uploaded file exceeds 80 MiB limit.');
  }

  const contentHash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 10);
  const safeStem =
    path
      .basename(rawName, ext)
      .replace(/[^a-zA-Z0-9._\u4e00-\u9fa5 -]/g, '_')
      .trim()
      .slice(0, 64) || 'buffer';
  const uploadsDir = path.join(cacheDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const savedPath = path.join(uploadsDir, `${safeStem}_${contentHash}${ext}`);
  fs.writeFileSync(savedPath, buf);

  const cleanTitle = ext === '.epub' ? undefined : path.basename(rawName, ext);
  return importLocalBook(savedPath, cacheDir, cleanTitle);
}

function loadBookFullText(book: LocalBookMeta): string {
  const srcExists = fs.existsSync(book.filePath);
  const srcMtimeMs = srcExists ? getSourceMtimeMs(book.filePath) : 0;

  const memHit = getCachedBookText(book.id, srcMtimeMs);
  if (memHit !== null) {
    return memHit;
  }

  if (book.cachePath && fs.existsSync(book.cachePath)) {
    const cacheMtimeMs = getSourceMtimeMs(book.cachePath);
    if (!srcExists || cacheMtimeMs >= srcMtimeMs) {
      const cachedText = fs.readFileSync(book.cachePath, 'utf-8');
      rememberBookText(book.id, srcMtimeMs, cachedText);
      return cachedText;
    }
  }

  if (!srcExists) {
    throw new Error(`${book.format === 'epub' ? 'EPUB' : 'Book'} file moved or deleted: ${book.filePath}`);
  }

  let fullText: string;
  if (book.format === 'epub') {
    fullText = parseEpubFile(book.filePath).fullText;
  } else {
    const buf = fs.readFileSync(book.filePath);
    const decoded =
      book.encoding === 'utf-8'
        ? new TextDecoder('utf-8').decode(buf).replace(/^\uFEFF/, '')
        : new TextDecoder('gb18030').decode(buf).replace(/^\uFEFF/, '');
    fullText = normalizeNewlines(decoded);
  }

  if (book.cachePath) {
    try {
      fs.mkdirSync(path.dirname(book.cachePath), { recursive: true });
      fs.writeFileSync(book.cachePath, fullText, 'utf-8');
    } catch {
      // Non-fatal if cache refresh fails
    }
  }
  rememberBookText(book.id, srcMtimeMs, fullText);
  return fullText;
}

export function readLocalBookPage(book: LocalBookMeta, requestedOffset: number, pageSize = 700): LocalTxtPageResult {
  const fullText = loadBookFullText(book);

  const totalLength = fullText.length;
  const safeSize = Math.min(3000, Math.max(40, Math.round(pageSize)));
  const minStep = Math.floor(safeSize * 0.55);
  const start = Math.max(0, Math.min(requestedOffset, Math.max(0, totalLength - 1)));
  let end = Math.min(totalLength, start + safeSize);

  if (end < totalLength) {
    const lookBack = fullText.lastIndexOf('\n', end);
    if (lookBack > start + minStep) {
      end = lookBack + 1;
    }
  }

  let prevOffset = 0;
  if (start > 0) {
    const rawPrev = Math.max(0, start - safeSize);
    if (rawPrev > 0) {
      const forwardNl = fullText.indexOf('\n', rawPrev);
      if (forwardNl !== -1 && forwardNl + 1 <= start - minStep) {
        prevOffset = forwardNl + 1;
      } else {
        prevOffset = rawPrev;
      }
    }
  }

  const slice = fullText.slice(start, end);
  const nextOffset = end >= totalLength ? start : end;
  const progressPercent =
    totalLength === 0 ? 100 : Math.min(100, Number((((start + slice.length) / totalLength) * 100).toFixed(1)));

  let currentChapter = 'seg_00';
  for (let i = book.chapters.length - 1; i >= 0; i -= 1) {
    if (book.chapters[i].offset <= start) {
      currentChapter = book.chapters[i].title;
      break;
    }
  }

  return {
    bookId: book.id,
    title: book.title,
    text: slice,
    offset: start,
    nextOffset,
    prevOffset,
    totalLength,
    progressPercent,
    currentChapter,
  };
}
