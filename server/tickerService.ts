import { stateStore } from './store/stateStore.ts';

export interface TickerItem {
  symbol: string;
  price: number;
  changePercent: number;
  market?: 'NSE' | 'BSE' | 'CRYPTO';
  currency?: 'INR' | 'USD';
}

export interface TickerResponse {
  ok: boolean;
  source: string | null;
  freshness: 'live' | 'delayed' | 'cached' | 'unavailable';
  retrievedAt: string;
  items: TickerItem[];
  error?: string;
}

const INDIAN_BENCHMARKS: ReadonlyArray<{ yahooSymbol: string; label: string; market: 'NSE' | 'BSE' }> = [
  { yahooSymbol: '^NSEI', label: 'NIFTY 50', market: 'NSE' },
  { yahooSymbol: '^BSESN', label: 'SENSEX', market: 'BSE' },
  { yahooSymbol: 'RELIANCE.NS', label: 'RELIANCE', market: 'NSE' },
  { yahooSymbol: 'TCS.NS', label: 'TCS', market: 'NSE' },
  { yahooSymbol: 'HDFCBANK.NS', label: 'HDFCBANK', market: 'NSE' },
  { yahooSymbol: 'INFY.NS', label: 'INFY', market: 'NSE' },
];

const BINANCE_SYMBOLS = [
  'BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT', 'LINKUSDT', 'AVAXUSDT',
];

const COINGECKO_MAP: ReadonlyArray<{ id: string; symbol: string }> = [
  { id: 'bitcoin', symbol: 'BTC' },
  { id: 'ethereum', symbol: 'ETH' },
  { id: 'binancecoin', symbol: 'BNB' },
  { id: 'solana', symbol: 'SOL' },
  { id: 'ripple', symbol: 'XRP' },
];

const CACHE_TTL_MS = 30 * 1000;
const STORE_NS = 'ticker';
const STORE_KEY = 'latest';
let cachedTicker: { data: TickerResponse; expiresAt: number } | null = null;

async function fetchYahooSingle(entry: { yahooSymbol: string; label: string; market: 'NSE' | 'BSE' }): Promise<TickerItem | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(entry.yahooSymbol)}?interval=1d&range=5d`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'NewsBuddy/2.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          meta?: {
            regularMarketPrice?: number;
            chartPreviousClose?: number;
            previousClose?: number;
          };
        }>;
      };
    };
    const meta = json.chart?.result?.[0]?.meta;
    const price = meta?.regularMarketPrice;
    const prev = meta?.previousClose ?? meta?.chartPreviousClose;
    if (typeof price !== 'number' || !Number.isFinite(price)) return null;
    const changePercent =
      typeof prev === 'number' && Number.isFinite(prev) && prev > 0 ? ((price - prev) / prev) * 100 : 0;

    return {
      symbol: entry.label,
      price,
      changePercent,
      market: entry.market,
      currency: 'INR',
    };
  } catch {
    return null;
  }
}

async function fetchIndianEquitiesTicker(): Promise<TickerItem[]> {
  const results = await Promise.all(INDIAN_BENCHMARKS.map(fetchYahooSingle));
  return results.filter((item): item is TickerItem => item !== null);
}

async function fetchFromBinance(): Promise<TickerItem[]> {
  const url = `https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(BINANCE_SYMBOLS))}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
  const rows = (await res.json()) as Array<{
    symbol?: string;
    lastPrice?: string;
    priceChangePercent?: string;
  }>;
  return rows
    .filter((r) => r.symbol && r.lastPrice != null)
    .map((r) => ({
      symbol: r.symbol!.replace(/USDT$/, ''),
      price: Number.parseFloat(r.lastPrice!),
      changePercent: Number.parseFloat(r.priceChangePercent ?? '0'),
      market: 'CRYPTO' as const,
      currency: 'USD' as const,
    }))
    .filter((r) => Number.isFinite(r.price) && Number.isFinite(r.changePercent));
}

async function fetchFromCoinGecko(): Promise<TickerItem[]> {
  const ids = COINGECKO_MAP.map((c) => c.id).join(',');
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`);
  const payload = (await res.json()) as Record<string, { usd?: number; usd_24h_change?: number }>;
  const items: TickerItem[] = [];
  for (const entry of COINGECKO_MAP) {
    const row = payload[entry.id];
    if (row && typeof row.usd === 'number' && Number.isFinite(row.usd)) {
      items.push({
        symbol: entry.symbol,
        price: row.usd,
        changePercent: typeof row.usd_24h_change === 'number' && Number.isFinite(row.usd_24h_change) ? row.usd_24h_change : 0,
        market: 'CRYPTO',
        currency: 'USD',
      });
    }
  }
  return items;
}

export async function getLiveTicker(): Promise<TickerResponse> {
  if (cachedTicker && Date.now() < cachedTicker.expiresAt) {
    return { ...cachedTicker.data, freshness: 'cached' };
  }

  const retrievedAt = new Date().toISOString();
  const sources: string[] = [];

  const [indianItems, cryptoItems] = await Promise.all([
    fetchIndianEquitiesTicker().catch(() => [] as TickerItem[]),
    fetchFromBinance()
      .then((items) => {
        if (items.length > 0) sources.push('Binance');
        return items;
      })
      .catch(async () => {
        try {
          const cg = await fetchFromCoinGecko();
          if (cg.length > 0) sources.push('CoinGecko');
          return cg;
        } catch {
          return [] as TickerItem[];
        }
      }),
  ]);

  if (indianItems.length > 0) {
    sources.unshift('NSE/BSE Delayed');
  }

  const combined = [...indianItems, ...cryptoItems];
  if (combined.length > 0) {
    const data: TickerResponse = {
      ok: true,
      source: sources.join(' + '),
      freshness: indianItems.length > 0 ? 'delayed' : 'live',
      retrievedAt,
      items: combined,
    };
    cachedTicker = { data, expiresAt: Date.now() + CACHE_TTL_MS };
    stateStore.setJson(STORE_NS, STORE_KEY, data, 15 * 60 * 1000, 2);
    return data;
  }

  if (cachedTicker?.data.items.length) {
    return { ...cachedTicker.data, freshness: 'cached' };
  }

  const persisted = stateStore.getJsonAllowStale<TickerResponse>(STORE_NS, STORE_KEY);
  if (persisted?.value.items.length) {
    return { ...persisted.value, freshness: 'cached' };
  }

  return {
    ok: false,
    source: null,
    freshness: 'unavailable',
    retrievedAt,
    items: [],
    error: 'Market ticker temporarily unavailable',
  };
}
