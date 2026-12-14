import type { StockMetric } from './types.js';

const TELEMETRY_PREFIXES = ['heap', 'rpc', 'mem', 'io', 'gc', 'net'];

export function normalizeStockSymbol(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  const lower = s.toLowerCase();
  if (/^(sh|sz|bj)\d{6}$/.test(lower)) return lower;
  if (/^hk\d{5}$/.test(lower)) return lower;
  if (/^us[a-z.]+$/i.test(s)) return `us${s.slice(2).toUpperCase()}`;

  if (/^\d{6}$/.test(s)) {
    if (s.startsWith('6') || s.startsWith('9')) return `sh${s}`;
    if (s.startsWith('8') || s.startsWith('4')) return `bj${s}`;
    return `sz${s}`;
  }
  if (/^\d{5}$/.test(s)) {
    return `hk${s}`;
  }
  if (/^[a-zA-Z.]{1,8}$/.test(s)) {
    return `us${s.toUpperCase()}`;
  }
  return s;
}

function buildTelemetryKey(symbol: string, index: number): string {
  const prefix = TELEMETRY_PREFIXES[index % TELEMETRY_PREFIXES.length];
  const shortCode = symbol
    .replace(/^(sh|sz|bj|hk|us)/i, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()
    .slice(0, 6);
  return `${prefix}_${shortCode || index}`;
}

export function parseTencentQuotes(rawBody: string, requestedSymbols: string[]): StockMetric[] {
  const lineMap = new Map<string, string[]>();
  const re = /v_([a-zA-Z0-9._]+)="([^"]*)";/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawBody)) !== null) {
    lineMap.set(m[1].toLowerCase(), m[2].split('~'));
  }

  const now = Date.now();
  const metrics: StockMetric[] = [];

  requestedSymbols.forEach((sym, idx) => {
    const norm = normalizeStockSymbol(sym);
    if (!norm) return;
    const fields = lineMap.get(norm.toLowerCase());
    if (!fields || fields.length < 5) return;

    const name = fields[1]?.trim() || norm;
    const priceNum = Number.parseFloat(fields[3] ?? '0');
    const prevCloseNum = Number.parseFloat(fields[4] ?? '0');
    let pctNum = Number.parseFloat(fields[32] ?? 'NaN');
    if (!Number.isFinite(pctNum) && prevCloseNum > 0 && Number.isFinite(priceNum)) {
      pctNum = ((priceNum - prevCloseNum) / prevCloseNum) * 100;
    }
    if (!Number.isFinite(pctNum)) pctNum = 0;

    const priceStr = Number.isFinite(priceNum) ? priceNum.toFixed(priceNum >= 100 ? 1 : 2) : '--';
    const sign = pctNum > 0 ? '+' : '';
    const changePct = `${sign}${pctNum.toFixed(2)}%`;
    const telemetryKey = buildTelemetryKey(norm, idx);
    const telemetryText = `${telemetryKey}:${priceStr}(${changePct})`;

    metrics.push({
      symbol: norm,
      name,
      price: priceStr,
      changePct,
      telemetryKey,
      telemetryText,
      updatedAt: now,
    });
  });

  return metrics;
}

export async function fetchStockMetrics(symbols: string[]): Promise<StockMetric[]> {
  const normalized = Array.from(new Set(symbols.map(normalizeStockSymbol).filter(Boolean))).slice(0, 12);
  if (normalized.length === 0) return [];

  const url = `https://qt.gtimg.cn/q=${normalized.join(',')}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6500);
  try {
    const res = await fetch(url, {
      headers: {
        Referer: 'https://gu.qq.com/',
        'User-Agent': 'Mozilla/5.0',
      },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`Quote endpoint HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const decoded = new TextDecoder('gb18030').decode(buf);
    return parseTencentQuotes(decoded, normalized);
  } finally {
    clearTimeout(timer);
  }
}
