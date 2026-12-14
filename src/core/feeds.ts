import { decodeHtmlEntities, htmlToPlainText } from './epub.js';
import type { FeedItem, FeedSourceId } from './types.js';

const COMMON_HEADERS = {
  'User-Agent': 'DocInspector/0.3 (+https://github.com/modelcontextprotocol)',
  Accept: 'application/json, application/xml, text/xml, text/html, */*',
};

function stripToSummary(raw: string, maxChars = 600): string {
  if (!raw) return '';
  const cdataCleaned = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const plain = htmlToPlainText(cdataCleaned).text || decodeHtmlEntities(cdataCleaned.replace(/<[^>]+>/g, '')).trim();
  return plain.length > maxChars ? `${plain.slice(0, maxChars)}...` : plain;
}

export function sanitizeHttpUrl(raw: string): string {
  const cleaned = decodeHtmlEntities(raw.replace(/<[^>]+>/g, '').trim());
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Reject non-URL or unsupported URI schemes
  }
  return '';
}

function extractXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(block);
  if (!m) return '';
  return m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
}

export function parseRssOrAtomXml(xml: string, source: FeedSourceId = 'custom'): FeedItem[] {
  const items: FeedItem[] = [];

  // RSS 2.0 <item>
  const itemRe = /<item\b[\s\S]*?<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null && items.length < 30) {
    const block = m[0];
    const title = decodeHtmlEntities(extractXmlTag(block, 'title').replace(/<[^>]+>/g, '').trim());
    const link = extractXmlTag(block, 'link') || extractXmlTag(block, 'guid');
    const desc = extractXmlTag(block, 'content:encoded') || extractXmlTag(block, 'description');
    const pubDate = extractXmlTag(block, 'pubDate');
    const creator = extractXmlTag(block, 'dc:creator') || extractXmlTag(block, 'author');
    if (!title) continue;

    items.push({
      id: `${source}_${items.length}_${Buffer.from(title).toString('base64').slice(0, 8)}`,
      source,
      title,
      url: sanitizeHttpUrl(link),
      author: creator ? decodeHtmlEntities(creator.replace(/<[^>]+>/g, '').trim()) : undefined,
      meta: [creator ? creator.slice(0, 20) : '', pubDate ? pubDate.slice(0, 16) : ''].filter(Boolean).join(' · ') || 'rss',
      summary: stripToSummary(desc, 900) || title,
      publishedAt: pubDate || undefined,
    });
  }

  if (items.length > 0) return items;

  // Atom <entry>
  const entryRe = /<entry\b[\s\S]*?<\/entry>/gi;
  while ((m = entryRe.exec(xml)) !== null && items.length < 30) {
    const block = m[0];
    const title = decodeHtmlEntities(extractXmlTag(block, 'title').replace(/<[^>]+>/g, '').trim());
    const linkMatch = /<link\b[^>]*href=["']([^"']+)["']/i.exec(block);
    const link = linkMatch ? linkMatch[1] : extractXmlTag(block, 'id');
    const content = extractXmlTag(block, 'content') || extractXmlTag(block, 'summary');
    const updated = extractXmlTag(block, 'updated') || extractXmlTag(block, 'published');
    const authorName = extractXmlTag(extractXmlTag(block, 'author'), 'name');
    if (!title) continue;

    items.push({
      id: `${source}_${items.length}_${Buffer.from(title).toString('base64').slice(0, 8)}`,
      source,
      title,
      url: sanitizeHttpUrl(link),
      author: authorName || undefined,
      meta: [authorName, updated ? updated.slice(0, 10) : ''].filter(Boolean).join(' · ') || 'atom',
      summary: stripToSummary(content, 900) || title,
      publishedAt: updated || undefined,
    });
  }

  return items;
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: COMMON_HEADERS, signal: ctrl.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGitHubTrending(): Promise<FeedItem[]> {
  const sinceDate = new Date(Date.now() - 7 * 86400 * 1000).toISOString().slice(0, 10);
  const apiUrl = `https://api.github.com/search/repositories?q=created:>${sinceDate}&sort=stars&order=desc&per_page=20`;
  const raw = await fetchWithTimeout(apiUrl);
  const json = JSON.parse(raw) as { items?: Array<Record<string, unknown>> };
  const repos = Array.isArray(json.items) ? json.items : [];

  return repos.map((repo, idx) => {
    const fullName = String(repo.full_name ?? `repo_${idx}`);
    const desc = typeof repo.description === 'string' ? repo.description : 'No description provided.';
    const stars = typeof repo.stargazers_count === 'number' ? repo.stargazers_count : 0;
    const forks = typeof repo.forks_count === 'number' ? repo.forks_count : 0;
    const lang = typeof repo.language === 'string' ? repo.language : 'polyglot';
    const htmlUrl = typeof repo.html_url === 'string' ? repo.html_url : `https://github.com/${fullName}`;
    const topics = Array.isArray(repo.topics) ? (repo.topics as string[]).slice(0, 5).join(', ') : '';

    return {
      id: `gh_${repo.id ?? idx}`,
      source: 'github',
      title: fullName,
      url: htmlUrl,
      meta: `${lang} · ★${stars} · forks:${forks}`,
      summary: [
        `Repository: ${fullName} (${lang})`,
        `Stars: ${stars} | Forks: ${forks}`,
        topics ? `Topics: ${topics}` : '',
        '',
        desc,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  });
}

async function fetchHackerNews(): Promise<FeedItem[]> {
  const raw = await fetchWithTimeout('https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=20');
  const json = JSON.parse(raw) as { hits?: Array<Record<string, unknown>> };
  const hits = Array.isArray(json.hits) ? json.hits : [];

  return hits.map((hit, idx) => {
    const objectId = String(hit.objectID ?? idx);
    const title = String(hit.title ?? 'Untitled');
    const points = typeof hit.points === 'number' ? hit.points : 0;
    const numComments = typeof hit.num_comments === 'number' ? hit.num_comments : 0;
    const author = typeof hit.author === 'string' ? hit.author : 'hn';
    const storyText = typeof hit.story_text === 'string' ? stripToSummary(hit.story_text, 900) : '';
    const extUrl = typeof hit.url === 'string' && hit.url ? hit.url : `https://news.ycombinator.com/item?id=${objectId}`;

    return {
      id: `hn_${objectId}`,
      source: 'hn',
      title,
      url: extUrl,
      author,
      meta: `${points} pts · ${numComments} comments · @${author}`,
      summary: [
        title,
        `Target: ${extUrl}`,
        `Discussion: https://news.ycombinator.com/item?id=${objectId} (${points} pts, ${numComments} comments)`,
        storyText ? `\n${storyText}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  });
}

async function fetchV2exHot(): Promise<FeedItem[]> {
  const raw = await fetchWithTimeout('https://www.v2ex.com/api/topics/hot.json');
  const topics = JSON.parse(raw) as Array<Record<string, unknown>>;
  if (!Array.isArray(topics)) return [];

  return topics.slice(0, 25).map((t, idx) => {
    const id = String(t.id ?? idx);
    const title = String(t.title ?? 'Untitled');
    const replies = typeof t.replies === 'number' ? t.replies : 0;
    const node = (t.node as Record<string, unknown> | undefined)?.title ?? 'v2ex';
    const member = (t.member as Record<string, unknown> | undefined)?.username ?? 'anon';
    const content = typeof t.content === 'string' ? t.content.trim() : '';
    const url = typeof t.url === 'string' ? t.url : `https://www.v2ex.com/t/${id}`;

    return {
      id: `v2_${id}`,
      source: 'v2ex',
      title,
      url,
      author: String(member),
      meta: `[${String(node)}] · ${replies} replies · @${String(member)}`,
      summary: content ? `${title}\n\n${stripToSummary(content, 1200)}` : title,
    };
  });
}

export async function fetchFeedItems(source: FeedSourceId, customUrl = ''): Promise<FeedItem[]> {
  if (source === 'github') {
    return fetchGitHubTrending();
  }
  if (source === 'hn') {
    return fetchHackerNews();
  }
  if (source === 'v2ex') {
    return fetchV2exHot();
  }
  const safeUrl = sanitizeHttpUrl(customUrl);
  if (!safeUrl) {
    throw new Error('Provide a valid http(s):// RSS or Atom feed URL in CFG.');
  }
  const xml = await fetchWithTimeout(safeUrl);
  const parsed = parseRssOrAtomXml(xml, 'custom');
  if (parsed.length === 0) {
    throw new Error('No RSS <item> or Atom <entry> elements found at URL.');
  }
  return parsed;
}
