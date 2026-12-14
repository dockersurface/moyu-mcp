import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { LocalChapter } from './types.js';

interface ZipEntryInfo {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

interface TocEntry {
  file: string;
  fragment: string;
  label: string;
}

const ANCHOR_START = '\uE000';
const ANCHOR_END = '\uE001';

function parseZipEntries(buf: Buffer): Map<string, ZipEntryInfo> {
  const minEocdSize = 22;
  const maxSearch = Math.min(buf.length, 65557);
  let eocdOffset = -1;

  for (let i = buf.length - minEocdSize; i >= buf.length - maxSearch; i -= 1) {
    if (i >= 0 && buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid EPUB archive (missing ZIP End of Central Directory).');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, ZipEntryInfo>();

  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
      break;
    }
    const method = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);

    const rawName = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf-8');
    const normalizedName = rawName.replace(/\\/g, '/');
    entries.set(normalizedName, {
      name: normalizedName,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    ptr += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function readZipEntryBuffer(buf: Buffer, entry: ZipEntryInfo): Buffer {
  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
    throw new Error(`Corrupt ZIP local header for ${entry.name}`);
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const slice = buf.subarray(dataStart, dataStart + entry.compressedSize);

  if (entry.method === 0) {
    return slice;
  }
  if (entry.method === 8) {
    return zlib.inflateRawSync(slice);
  }
  throw new Error(`Unsupported ZIP compression method (${entry.method}) in ${entry.name}`);
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ldquo;|&#8220;/gi, '“')
    .replace(/&rdquo;|&#8221;/gi, '”')
    .replace(/&lsquo;|&#8216;/gi, '‘')
    .replace(/&rsquo;|&#8217;/gi, '’')
    .replace(/&mdash;|&#8212;/gi, '—')
    .replace(/&hellip;|&#8230;/gi, '…')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
  }
  return attrs;
}

export function htmlToPlainText(
  xhtml: string,
  anchorIds?: ReadonlySet<string>,
): { heading: string | null; text: string; anchorOffsets: Map<string, number> } {
  let withoutScripts = xhtml
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '');

  const headingMatch =
    /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(withoutScripts) ??
    /<title[^>]*>([\s\S]*?)<\/title>/i.exec(xhtml);
  const heading = headingMatch
    ? decodeHtmlEntities(headingMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()) || null
    : null;

  if (anchorIds && anchorIds.size > 0) {
    withoutScripts = withoutScripts.replace(/<([a-zA-Z0-9:_-]+)\b([^>]*)>/g, (full, _tag: string, attrPart: string) => {
      if (!attrPart) return full;
      const attrs = parseAttributes(attrPart);
      const id = attrs.id || attrs.name;
      if (id && anchorIds.has(id)) {
        return `${ANCHOR_START}${id}${ANCHOR_END}${full}`;
      }
      return full;
    });
  }

  const withBreaks = withoutScripts
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr|section|article)>/gi, '\n');

  const stripped = decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, ''));
  const lines = stripped
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim());

  const compact: string[] = [];
  let prevBlank = true;
  for (const line of lines) {
    const visibleCheck = line.replace(/\uE000[^\uE001]*\uE001/g, '').trim();
    if (!visibleCheck && !line.includes(ANCHOR_START)) {
      if (!prevBlank) {
        compact.push('');
        prevBlank = true;
      }
    } else {
      compact.push(line);
      if (visibleCheck) prevBlank = false;
    }
  }

  const rawJoined = compact.join('\n').trim();
  const anchorOffsets = new Map<string, number>();

  if (!anchorIds || anchorIds.size === 0 || !rawJoined.includes(ANCHOR_START)) {
    return {
      heading,
      text: rawJoined,
      anchorOffsets,
    };
  }

  let cleanText = '';
  let lastIndex = 0;
  const markerRe = /\uE000([^\uE001]+)\uE001/g;
  let m: RegExpExecArray | null;
  while ((m = markerRe.exec(rawJoined)) !== null) {
    cleanText += rawJoined.slice(lastIndex, m.index);
    const id = m[1];
    if (!anchorOffsets.has(id)) {
      anchorOffsets.set(id, cleanText.length);
    }
    lastIndex = m.index + m[0].length;
  }
  cleanText += rawJoined.slice(lastIndex);

  // Trim any leading newline introduced by a top-of-document empty marker line
  const leadingTrim = cleanText.length - cleanText.trimStart().length;
  const finalClean = cleanText.trim();
  if (leadingTrim > 0) {
    for (const [k, v] of anchorOffsets.entries()) {
      anchorOffsets.set(k, Math.max(0, Math.min(finalClean.length, v - leadingTrim)));
    }
  }

  return {
    heading,
    text: finalClean,
    anchorOffsets,
  };
}

function safeDecodeUri(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function resolveZipTarget(baseDir: string, href: string): { file: string; fragment: string } {
  const [rawFile, rawFrag = ''] = href.split('#');
  const trimmedFile = rawFile.trim();
  if (!trimmedFile) {
    return { file: '', fragment: safeDecodeUri(rawFrag.trim()) };
  }
  const cleanHref = safeDecodeUri(trimmedFile);
  const joined = path.posix.normalize(baseDir ? `${baseDir}/${cleanHref}` : cleanHref);
  return {
    file: joined.replace(/^\/+/, ''),
    fragment: safeDecodeUri(rawFrag.trim()),
  };
}

function resolveZipRelative(baseDir: string, href: string): string {
  return resolveZipTarget(baseDir, href).file;
}

function parseNcxTocEntries(ncxXml: string, ncxDir: string): TocEntry[] {
  const out: TocEntry[] = [];
  const itemRe = /<navLabel>\s*<text>([\s\S]*?)<\/text>\s*<\/navLabel>\s*<content\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(ncxXml)) !== null) {
    const label = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
    const attrs = parseAttributes(m[2]);
    if (label && attrs.src) {
      const target = resolveZipTarget(ncxDir, attrs.src);
      if (target.file) {
        out.push({ file: target.file, fragment: target.fragment, label });
      }
    }
  }
  return out;
}

export function parseNavXhtmlEntries(navXhtml: string, navDir: string): TocEntry[] {
  const navMatch =
    /<nav\b[^>]*(?:epub:type|role)\s*=\s*["'][^"']*\b(?:toc|doc-toc)\b[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i.exec(
      navXhtml,
    ) ?? /<nav\b[^>]*>([\s\S]*?)<\/nav>/i.exec(navXhtml);
  const scope = navMatch ? navMatch[1] : navXhtml;

  const out: TocEntry[] = [];
  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(scope)) !== null) {
    const attrs = parseAttributes(m[1]);
    const label = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
    if (label && attrs.href) {
      const target = resolveZipTarget(navDir, attrs.href);
      if (target.file) {
        out.push({ file: target.file, fragment: target.fragment, label });
      }
    }
  }
  return out;
}

export interface ParsedEpubResult {
  title: string;
  fullText: string;
  chapters: LocalChapter[];
}

export function parseEpubFile(epubPath: string): ParsedEpubResult {
  const buf = fs.readFileSync(epubPath);
  const entries = parseZipEntries(buf);

  let opfPath = '';
  const containerEntry = entries.get('META-INF/container.xml');
  if (containerEntry) {
    const containerXml = readZipEntryBuffer(buf, containerEntry).toString('utf-8');
    const rootMatch = /full-path\s*=\s*["']([^"']+)["']/i.exec(containerXml);
    if (rootMatch) {
      opfPath = rootMatch[1].replace(/^\/+/, '');
    }
  }
  if (!opfPath || !entries.has(opfPath)) {
    for (const key of entries.keys()) {
      if (key.toLowerCase().endsWith('.opf')) {
        opfPath = key;
        break;
      }
    }
  }
  if (!opfPath || !entries.has(opfPath)) {
    throw new Error('Invalid EPUB: package .opf manifest not found.');
  }

  const opfXml = readZipEntryBuffer(buf, entries.get(opfPath)!).toString('utf-8');
  const opfDir = path.posix.dirname(opfPath) === '.' ? '' : path.posix.dirname(opfPath);

  const titleMatch = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opfXml);
  const extractedTitle = titleMatch
    ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '').trim())
    : '';
  const fallbackTitle = path.basename(epubPath, path.extname(epubPath));
  const title = extractedTitle || fallbackTitle;

  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  const itemRe = /<item\b([^>]*)\/?>/gi;
  let itemMatch: RegExpExecArray | null;
  let ncxZipPath = '';
  let navZipPath = '';

  while ((itemMatch = itemRe.exec(opfXml)) !== null) {
    const attrs = parseAttributes(itemMatch[1]);
    if (attrs.id && attrs.href) {
      const resolvedHref = resolveZipRelative(opfDir, attrs.href);
      const mediaType = (attrs['media-type'] ?? '').toLowerCase();
      const properties = (attrs.properties ?? '').toLowerCase();
      manifest.set(attrs.id, { href: resolvedHref, mediaType, properties });

      if (/\bnav\b/.test(properties)) {
        navZipPath = resolvedHref;
      }
      if (mediaType.includes('dtbncx') || resolvedHref.toLowerCase().endsWith('.ncx')) {
        ncxZipPath = resolvedHref;
      }
    }
  }

  let tocEntries: TocEntry[] = [];
  if (navZipPath && entries.has(navZipPath)) {
    const navHtml = readZipEntryBuffer(buf, entries.get(navZipPath)!).toString('utf-8');
    const navDir = path.posix.dirname(navZipPath) === '.' ? '' : path.posix.dirname(navZipPath);
    tocEntries = parseNavXhtmlEntries(navHtml, navDir);
  }
  if (tocEntries.length === 0 && ncxZipPath && entries.has(ncxZipPath)) {
    const ncxXml = readZipEntryBuffer(buf, entries.get(ncxZipPath)!).toString('utf-8');
    const ncxDir = path.posix.dirname(ncxZipPath) === '.' ? '' : path.posix.dirname(ncxZipPath);
    tocEntries = parseNcxTocEntries(ncxXml, ncxDir);
  }

  const tocByFile = new Map<string, TocEntry[]>();
  for (const item of tocEntries) {
    const list = tocByFile.get(item.file) ?? [];
    list.push(item);
    tocByFile.set(item.file, list);
  }

  const spineIds: string[] = [];
  const itemrefRe = /<itemref\b([^>]*)\/?>/gi;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = itemrefRe.exec(opfXml)) !== null) {
    const attrs = parseAttributes(refMatch[1]);
    if (attrs.idref && attrs.linear !== 'no') {
      spineIds.push(attrs.idref);
    }
  }

  const targetPaths: string[] = [];
  for (const id of spineIds) {
    const item = manifest.get(id);
    if (item && entries.has(item.href)) {
      targetPaths.push(item.href);
    }
  }

  if (targetPaths.length === 0) {
    for (const key of entries.keys()) {
      if (/\.(xhtml|html|htm)$/i.test(key) && key !== navZipPath) {
        targetPaths.push(key);
      }
    }
  }

  const chapters: LocalChapter[] = [];
  const chunks: string[] = [];
  let currentLength = 0;

  targetPaths.forEach((entryPath, idx) => {
    const entry = entries.get(entryPath);
    if (!entry) return;

    const fileToc = tocByFile.get(entryPath) ?? [];
    const anchorSet = new Set<string>();
    for (const t of fileToc) {
      if (t.fragment) anchorSet.add(t.fragment);
    }

    const rawHtml = readZipEntryBuffer(buf, entry).toString('utf-8');
    const parsed = htmlToPlainText(rawHtml, anchorSet);
    if (!parsed.text) return;

    const blockStart = chunks.length === 0 ? 0 : currentLength + 2;

    if (fileToc.length > 0) {
      for (const t of fileToc) {
        const rel = t.fragment ? (parsed.anchorOffsets.get(t.fragment) ?? 0) : 0;
        const absOffset = blockStart + rel;
        const prev = chapters[chapters.length - 1];
        if (prev && prev.offset === absOffset) {
          prev.title = t.label;
        } else {
          chapters.push({
            title: t.label,
            offset: absOffset,
          });
        }
      }
    } else {
      chapters.push({
        title: parsed.heading || `Section ${idx + 1}`,
        offset: blockStart,
      });
    }

    const block = chunks.length === 0 ? parsed.text : `\n\n${parsed.text}`;
    chunks.push(block);
    currentLength += block.length;
  });

  chapters.sort((a, b) => a.offset - b.offset);

  const fullText = chunks.join('');
  if (!fullText.trim()) {
    throw new Error('EPUB contains no readable text chapters.');
  }

  return {
    title,
    fullText,
    chapters,
  };
}
