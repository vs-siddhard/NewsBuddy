import { cleanString, isNonPlaceholderKey, isValidStockSymbol } from './middleware/security.ts';
import { recordUsageStat } from './middleware/telemetry.ts';
import { stateStore } from './store/stateStore.ts';

export interface OhlcvCandle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TechnicalIndicators {
  sma20: Array<number | null>;
  sma50: Array<number | null>;
  ema12: Array<number | null>;
  ema26: Array<number | null>;
  rsi14: Array<number | null>;
  macd: {
    line: Array<number | null>;
    signal: Array<number | null>;
    histogram: Array<number | null>;
  };
  bollinger: {
    upper: Array<number | null>;
    middle: Array<number | null>;
    lower: Array<number | null>;
  };
  latest: {
    sma20: number | null;
    sma50: number | null;
    ema12: number | null;
    ema26: number | null;
    rsi14: number | null;
    macd: number | null;
    macdSignal: number | null;
    macdHistogram: number | null;
    macdRegime: 'Bullish Crossover' | 'Bearish Crossover' | 'Neutral';
    bollingerPosition: 'Above Upper' | 'Near Upper' | 'Mid-Band' | 'Near Lower' | 'Below Lower' | 'Insufficient Data';
  };
}

export interface RiskAnalytics {
  tradingDays: number;
  periodReturnPct: number;
  annualizedReturnPct: number;
  annualizedVolatilityPct: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  valueAtRisk95Pct: number;
  positiveDaysPct: number;
}

export interface StockCatalogItem {
  symbol: string;
  name: string;
  exchange: 'NSE' | 'BSE';
  sector: string;
  currency: 'INR';
  twelveDataSymbol: string;
}

export interface MarketHistoryResponse {
  symbol: string;
  name: string;
  exchange: 'NSE' | 'BSE';
  sector: string;
  currency: string;
  range: '3mo' | '6mo' | '1y';
  provider: string;
  freshness: 'live' | 'delayed' | 'end_of_day' | 'cached';
  retrievedAt: string;
  marketTimestamp: string | null;
  latestPrice: number;
  previousClose: number;
  change: number;
  changePercent: number;
  dayHigh: number;
  dayLow: number;
  volume: number;
  candles: OhlcvCandle[];
  indicators: TechnicalIndicators;
  risk: RiskAnalytics;
}

export interface PortfolioRiskResponse {
  retrievedAt: string;
  range: '3mo' | '6mo' | '1y';
  riskFreeRatePct: number;
  alignedTradingDays: number;
  holdings: Array<{
    symbol: string;
    name: string;
    weight: number;
    annualizedReturnPct: number;
    annualizedVolatilityPct: number;
    maxDrawdownPct: number;
  }>;
  portfolio: {
    annualizedReturnPct: number;
    annualizedVolatilityPct: number;
    sharpeRatio: number;
    maxDrawdownPct: number;
    valueAtRisk95Pct: number;
    diversificationRatio: number;
  };
  correlationMatrix: Array<{
    symbol: string;
    values: Record<string, number>;
  }>;
}

export const BSE_NSE_CATALOG: readonly StockCatalogItem[] = [
  { symbol: '^NSEI', name: 'NIFTY 50 Index', exchange: 'NSE', sector: 'Benchmark Index', currency: 'INR', twelveDataSymbol: 'NIFTY:NSE' },
  { symbol: '^BSESN', name: 'BSE SENSEX Index', exchange: 'BSE', sector: 'Benchmark Index', currency: 'INR', twelveDataSymbol: 'SENSEX:BSE' },
  { symbol: 'RELIANCE.NS', name: 'Reliance Industries Ltd', exchange: 'NSE', sector: 'Energy & Digital', currency: 'INR', twelveDataSymbol: 'RELIANCE:NSE' },
  { symbol: 'TCS.NS', name: 'Tata Consultancy Services', exchange: 'NSE', sector: 'IT Services', currency: 'INR', twelveDataSymbol: 'TCS:NSE' },
  { symbol: 'HDFCBANK.NS', name: 'HDFC Bank Ltd', exchange: 'NSE', sector: 'Banking & Finance', currency: 'INR', twelveDataSymbol: 'HDFCBANK:NSE' },
  { symbol: 'INFY.NS', name: 'Infosys Ltd', exchange: 'NSE', sector: 'IT Services', currency: 'INR', twelveDataSymbol: 'INFY:NSE' },
  { symbol: 'ICICIBANK.NS', name: 'ICICI Bank Ltd', exchange: 'NSE', sector: 'Banking & Finance', currency: 'INR', twelveDataSymbol: 'ICICIBANK:NSE' },
  { symbol: 'SBIN.NS', name: 'State Bank of India', exchange: 'NSE', sector: 'Banking & Finance', currency: 'INR', twelveDataSymbol: 'SBIN:NSE' },
  { symbol: 'BHARTIARTL.NS', name: 'Bharti Airtel Ltd', exchange: 'NSE', sector: 'Telecom', currency: 'INR', twelveDataSymbol: 'BHARTIARTL:NSE' },
  { symbol: 'ITC.NS', name: 'ITC Ltd', exchange: 'NSE', sector: 'FMCG', currency: 'INR', twelveDataSymbol: 'ITC:NSE' },
  { symbol: 'LT.NS', name: 'Larsen & Toubro Ltd', exchange: 'NSE', sector: 'Infrastructure', currency: 'INR', twelveDataSymbol: 'LT:NSE' },
  { symbol: 'TATAMOTORS.NS', name: 'Tata Motors Ltd', exchange: 'NSE', sector: 'Automotive', currency: 'INR', twelveDataSymbol: 'TATAMOTORS:NSE' },
  { symbol: 'BAJFINANCE.NS', name: 'Bajaj Finance Ltd', exchange: 'NSE', sector: 'NBFC', currency: 'INR', twelveDataSymbol: 'BAJFINANCE:NSE' },
  { symbol: 'WIPRO.NS', name: 'Wipro Ltd', exchange: 'NSE', sector: 'IT Services', currency: 'INR', twelveDataSymbol: 'WIPRO:NSE' },
];

const MARKET_CACHE_TTL_MS = 5 * 60 * 1000;
const MARKET_NAMESPACE = 'market_ohlcv';
const INDIA_RISK_FREE_RATE = 0.065; // 6.5% RBI 10Y / repo benchmark proxy

export class MarketServiceError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 502, code = 'MARKET_DATA_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function round(val: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function computeSMA(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) {
      out[i] = round(sum / period, 2);
    }
  }
  return out;
}

export function computeEMA(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((acc, v) => acc + v, 0) / period;
  out[period - 1] = round(ema, 2);
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = round(ema, 2);
  }
  return out;
}

export function computeRSI(values: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length <= period) return out;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = values[i] - values[i - 1];
    if (delta >= 0) avgGain += delta;
    else avgLoss += Math.abs(delta);
  }
  avgGain /= period;
  avgLoss /= period;

  const firstRsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  out[period] = round(firstRsi, 2);

  for (let i = period + 1; i < values.length; i++) {
    const delta = values[i] - values[i - 1];
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? Math.abs(delta) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    out[i] = round(rsi, 2);
  }
  return out;
}

export function computeMACD(values: number[]): TechnicalIndicators['macd'] {
  const ema12 = computeEMA(values, 12);
  const ema26 = computeEMA(values, 26);
  const line: Array<number | null> = values.map((_, i) =>
    ema12[i] !== null && ema26[i] !== null ? round(ema12[i]! - ema26[i]!, 3) : null
  );

  const validStart = line.findIndex((v) => v !== null);
  const signal: Array<number | null> = new Array(values.length).fill(null);
  const histogram: Array<number | null> = new Array(values.length).fill(null);

  if (validStart !== -1) {
    const validLine = line.slice(validStart).map((v) => v ?? 0);
    const sigRaw = computeEMA(validLine, 9);
    for (let i = 0; i < sigRaw.length; i++) {
      const idx = validStart + i;
      if (sigRaw[i] !== null && line[idx] !== null) {
        signal[idx] = round(sigRaw[i]!, 3);
        histogram[idx] = round(line[idx]! - sigRaw[i]!, 3);
      }
    }
  }

  return { line, signal, histogram };
}

export function computeBollingerBands(
  values: number[],
  period = 20,
  stdMult = 2
): TechnicalIndicators['bollinger'] {
  const middle = computeSMA(values, period);
  const upper: Array<number | null> = new Array(values.length).fill(null);
  const lower: Array<number | null> = new Array(values.length).fill(null);

  for (let i = period - 1; i < values.length; i++) {
    const meanVal = middle[i];
    if (meanVal === null) continue;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = values[j] - meanVal;
      variance += diff * diff;
    }
    const std = Math.sqrt(variance / period);
    upper[i] = round(meanVal + stdMult * std, 2);
    lower[i] = round(meanVal - stdMult * std, 2);
  }

  return { upper, middle, lower };
}

export function computeTechnicalIndicators(candles: OhlcvCandle[]): TechnicalIndicators {
  const closes = candles.map((c) => c.close);
  const sma20 = computeSMA(closes, 20);
  const sma50 = computeSMA(closes, 50);
  const ema12 = computeEMA(closes, 12);
  const ema26 = computeEMA(closes, 26);
  const rsi14 = computeRSI(closes, 14);
  const macd = computeMACD(closes);
  const bollinger = computeBollingerBands(closes, 20, 2);

  const lastIdx = closes.length - 1;
  const lastClose = closes[lastIdx] ?? 0;
  const latestMacd = lastIdx >= 0 ? macd.line[lastIdx] : null;
  const latestSig = lastIdx >= 0 ? macd.signal[lastIdx] : null;
  const latestHist = lastIdx >= 0 ? macd.histogram[lastIdx] : null;

  let macdRegime: TechnicalIndicators['latest']['macdRegime'] = 'Neutral';
  if (latestMacd !== null && latestSig !== null) {
    if (latestMacd > latestSig) macdRegime = 'Bullish Crossover';
    else if (latestMacd < latestSig) macdRegime = 'Bearish Crossover';
  }

  const up = lastIdx >= 0 ? bollinger.upper[lastIdx] : null;
  const lo = lastIdx >= 0 ? bollinger.lower[lastIdx] : null;
  let bollingerPosition: TechnicalIndicators['latest']['bollingerPosition'] = 'Insufficient Data';
  if (up !== null && lo !== null && up > lo) {
    const pctB = (lastClose - lo) / (up - lo);
    if (pctB > 1) bollingerPosition = 'Above Upper';
    else if (pctB >= 0.8) bollingerPosition = 'Near Upper';
    else if (pctB <= 0) bollingerPosition = 'Below Lower';
    else if (pctB <= 0.2) bollingerPosition = 'Near Lower';
    else bollingerPosition = 'Mid-Band';
  }

  return {
    sma20,
    sma50,
    ema12,
    ema26,
    rsi14,
    macd,
    bollinger,
    latest: {
      sma20: lastIdx >= 0 ? sma20[lastIdx] : null,
      sma50: lastIdx >= 0 ? sma50[lastIdx] : null,
      ema12: lastIdx >= 0 ? ema12[lastIdx] : null,
      ema26: lastIdx >= 0 ? ema26[lastIdx] : null,
      rsi14: lastIdx >= 0 ? rsi14[lastIdx] : null,
      macd: latestMacd,
      macdSignal: latestSig,
      macdHistogram: latestHist,
      macdRegime,
      bollingerPosition,
    },
  };
}

export function computeRiskAnalytics(candles: OhlcvCandle[]): RiskAnalytics {
  if (candles.length < 2) {
    return {
      tradingDays: candles.length,
      periodReturnPct: 0,
      annualizedReturnPct: 0,
      annualizedVolatilityPct: 0,
      sharpeRatio: 0,
      maxDrawdownPct: 0,
      valueAtRisk95Pct: 0,
      positiveDaysPct: 0,
    };
  }

  const closes = candles.map((c) => c.close);
  const returns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0) {
      returns.push((closes[i] - closes[i - 1]) / closes[i - 1]);
    }
  }

  const first = closes[0];
  const last = closes[closes.length - 1];
  const periodReturn = first > 0 ? (last - first) / first : 0;
  const meanDaily = returns.reduce((acc, r) => acc + r, 0) / Math.max(1, returns.length);
  const variance =
    returns.reduce((acc, r) => acc + (r - meanDaily) ** 2, 0) / Math.max(1, returns.length - 1);
  const dailyStd = Math.sqrt(Math.max(0, variance));
  const annualizedReturn = meanDaily * 252;
  const annualizedVol = dailyStd * Math.sqrt(252);
  const sharpe = annualizedVol > 0 ? (annualizedReturn - INDIA_RISK_FREE_RATE) / annualizedVol : 0;

  let peak = closes[0];
  let maxDrawdown = 0;
  for (const price of closes) {
    if (price > peak) peak = price;
    const dd = peak > 0 ? (peak - price) / peak : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  const sortedReturns = [...returns].sort((a, b) => a - b);
  const varIdx = Math.max(0, Math.floor(sortedReturns.length * 0.05));
  const var95 = Math.abs(Math.min(0, sortedReturns[varIdx] ?? 0));
  const positiveDays = returns.filter((r) => r > 0).length;

  return {
    tradingDays: candles.length,
    periodReturnPct: round(periodReturn * 100, 2),
    annualizedReturnPct: round(annualizedReturn * 100, 2),
    annualizedVolatilityPct: round(annualizedVol * 100, 2),
    sharpeRatio: round(sharpe, 2),
    maxDrawdownPct: round(maxDrawdown * 100, 2),
    valueAtRisk95Pct: round(var95 * 100, 2),
    positiveDaysPct: round((positiveDays / Math.max(1, returns.length)) * 100, 1),
  };
}

function resolveCatalogEntry(rawSymbol: string): StockCatalogItem {
  const normalized = cleanString(rawSymbol, 20).toUpperCase();
  if (!isValidStockSymbol(normalized)) {
    throw new MarketServiceError('Invalid stock symbol format.', 400, 'INVALID_SYMBOL');
  }
  const found = BSE_NSE_CATALOG.find((item) => item.symbol === normalized);
  if (found) return found;

  const isBse = normalized.endsWith('.BO');
  const base = normalized.replace(/\.(NS|BO)$/, '');
  return {
    symbol: normalized.endsWith('.NS') || normalized.endsWith('.BO') || normalized.startsWith('^')
      ? normalized
      : `${normalized}.NS`,
    name: `${base} (${isBse ? 'BSE' : 'NSE'})`,
    exchange: isBse ? 'BSE' : 'NSE',
    sector: 'Indian Equities',
    currency: 'INR',
    twelveDataSymbol: `${base}:${isBse ? 'BSE' : 'NSE'}`,
  };
}

async function fetchFromTwelveData(
  entry: StockCatalogItem,
  range: '3mo' | '6mo' | '1y'
): Promise<{ candles: OhlcvCandle[]; provider: string; freshness: 'live' | 'delayed' | 'end_of_day'; marketTimestamp: string | null } | null> {
  const apiKey = process.env.MARKET_DATA_API_KEY?.trim();
  const provider = (process.env.MARKET_DATA_PROVIDER || 'twelvedata').replace(/\s+/g, '').toLowerCase();
  if (!isNonPlaceholderKey(apiKey) || !apiKey || provider !== 'twelvedata') return null;

  const outputsize = range === '1y' ? '252' : range === '6mo' ? '130' : '65';
  const endpoint = new URL('https://api.twelvedata.com/time_series');
  endpoint.searchParams.set('symbol', entry.twelveDataSymbol);
  endpoint.searchParams.set('interval', '1day');
  endpoint.searchParams.set('outputsize', outputsize);
  endpoint.searchParams.set('apikey', apiKey);

  const res = await fetch(endpoint.toString(), { signal: AbortSignal.timeout(7000) });
  if (!res.ok) return null;

  const payload = (await res.json()) as {
    status?: string;
    values?: Array<{ datetime: string; open: string; high: string; low: string; close: string; volume?: string }>;
  };

  if (payload.status === 'error' || !Array.isArray(payload.values) || payload.values.length < 10) {
    return null;
  }

  const candles: OhlcvCandle[] = payload.values
    .map((v) => ({
      date: v.datetime.slice(0, 10),
      open: Number(v.open),
      high: Number(v.high),
      low: Number(v.low),
      close: Number(v.close),
      volume: Number(v.volume ?? 0) || 0,
    }))
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .reverse();

  return {
    candles,
    provider: 'Twelve Data (Licensed)',
    freshness: 'live',
    marketTimestamp: candles[candles.length - 1]?.date ?? null,
  };
}

async function fetchFromAlphaVantage(
  entry: StockCatalogItem,
  range: '3mo' | '6mo' | '1y'
): Promise<{ candles: OhlcvCandle[]; provider: string; freshness: 'end_of_day'; marketTimestamp: string | null } | null> {
  const apiKey = process.env.MARKET_DATA_API_KEY?.trim();
  const provider = (process.env.MARKET_DATA_PROVIDER || '').replace(/\s+/g, '').toLowerCase();
  if (!isNonPlaceholderKey(apiKey) || !apiKey || provider !== 'alphavantage') return null;

  const avSymbol = entry.symbol.endsWith('.BO') ? entry.symbol.replace('.BO', '.BSE') : entry.symbol;
  const endpoint = new URL('https://www.alphavantage.co/query');
  endpoint.searchParams.set('function', 'TIME_SERIES_DAILY');
  endpoint.searchParams.set('symbol', avSymbol);
  endpoint.searchParams.set('outputsize', range === '1y' ? 'full' : 'compact');
  endpoint.searchParams.set('apikey', apiKey);

  const res = await fetch(endpoint.toString(), { signal: AbortSignal.timeout(7000) });
  if (!res.ok) return null;

  const payload = (await res.json()) as {
    'Time Series (Daily)'?: Record<
      string,
      { '1. open': string; '2. high': string; '3. low': string; '4. close': string; '5. volume': string }
    >;
  };

  const series = payload['Time Series (Daily)'];
  if (!series) return null;

  const limit = range === '1y' ? 252 : range === '6mo' ? 130 : 65;
  const candles: OhlcvCandle[] = Object.entries(series)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-limit)
    .map(([date, row]) => ({
      date,
      open: Number(row['1. open']),
      high: Number(row['2. high']),
      low: Number(row['3. low']),
      close: Number(row['4. close']),
      volume: Number(row['5. volume']) || 0,
    }))
    .filter((c) => Number.isFinite(c.close) && c.close > 0);

  if (candles.length < 10) return null;

  return {
    candles,
    provider: 'Alpha Vantage (Licensed)',
    freshness: 'end_of_day',
    marketTimestamp: candles[candles.length - 1]?.date ?? null,
  };
}

async function fetchFromYahooFinance(
  entry: StockCatalogItem,
  range: '3mo' | '6mo' | '1y'
): Promise<{ candles: OhlcvCandle[]; provider: string; freshness: 'delayed' | 'end_of_day'; marketTimestamp: string | null }> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(entry.symbol)}?interval=1d&range=${range}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'NewsBuddy/2.0',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(7000),
  });

  if (!res.ok) {
    throw new MarketServiceError(`Upstream market provider returned HTTP ${res.status}`, 502, 'MARKET_UPSTREAM_ERROR');
  }

  const payload = (await res.json()) as {
    chart?: {
      result?: Array<{
        meta?: { regularMarketTime?: number };
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            open?: Array<number | null>;
            high?: Array<number | null>;
            low?: Array<number | null>;
            close?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
        };
      }>;
      error?: { description?: string };
    };
  };

  const result = payload.chart?.result?.[0];
  const timestamps = result?.timestamp ?? [];
  const quote = result?.indicators?.quote?.[0];
  if (!result || !quote || timestamps.length === 0) {
    throw new MarketServiceError(
      payload.chart?.error?.description || `No historical OHLCV data available for ${entry.symbol}.`,
      404,
      'SYMBOL_NOT_FOUND'
    );
  }

  const candles: OhlcvCandle[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = quote.close?.[i];
    const open = quote.open?.[i] ?? close;
    const high = quote.high?.[i] ?? close;
    const low = quote.low?.[i] ?? close;
    const volume = quote.volume?.[i] ?? 0;

    if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) continue;
    const date = new Date(timestamps[i] * 1000).toISOString().slice(0, 10);
    candles.push({
      date,
      open: round(typeof open === 'number' && Number.isFinite(open) ? open : close, 2),
      high: round(typeof high === 'number' && Number.isFinite(high) ? high : close, 2),
      low: round(typeof low === 'number' && Number.isFinite(low) ? low : close, 2),
      close: round(close, 2),
      volume: typeof volume === 'number' && Number.isFinite(volume) ? Math.max(0, Math.round(volume)) : 0,
    });
  }

  if (candles.length < 5) {
    throw new MarketServiceError(`Insufficient OHLCV history for ${entry.symbol}.`, 502, 'INSUFFICIENT_HISTORY');
  }

  const marketTimestamp = result.meta?.regularMarketTime
    ? new Date(result.meta.regularMarketTime * 1000).toISOString()
    : candles[candles.length - 1].date;

  return {
    candles,
    provider: `${entry.exchange} Market Proxy (Delayed)`,
    freshness: 'delayed',
    marketTimestamp,
  };
}

export async function getMarketHistory(
  rawSymbol: string,
  range: '3mo' | '6mo' | '1y' = '6mo'
): Promise<MarketHistoryResponse> {
  recordUsageStat('marketRequests');
  const entry = resolveCatalogEntry(rawSymbol);
  const cacheKey = `${entry.symbol}:${range}`;

  const cached = stateStore.getJson<MarketHistoryResponse>(MARKET_NAMESPACE, cacheKey);
  if (cached) {
    recordUsageStat('marketCacheHits');
    return { ...cached, freshness: 'cached' };
  }

  const retrievedAt = new Date().toISOString();

  try {
    const fetched =
      (await fetchFromTwelveData(entry, range).catch(() => null)) ??
      (await fetchFromAlphaVantage(entry, range).catch(() => null)) ??
      (await fetchFromYahooFinance(entry, range));

    const { candles, provider, freshness, marketTimestamp } = fetched;
    const latest = candles[candles.length - 1];
    const prev = candles[candles.length - 2] ?? latest;
    const change = round(latest.close - prev.close, 2);
    const changePercent = prev.close > 0 ? round((change / prev.close) * 100, 2) : 0;

    const response: MarketHistoryResponse = {
      symbol: entry.symbol,
      name: entry.name,
      exchange: entry.exchange,
      sector: entry.sector,
      currency: entry.currency,
      range,
      provider,
      freshness,
      retrievedAt,
      marketTimestamp,
      latestPrice: latest.close,
      previousClose: prev.close,
      change,
      changePercent,
      dayHigh: latest.high,
      dayLow: latest.low,
      volume: latest.volume,
      candles,
      indicators: computeTechnicalIndicators(candles),
      risk: computeRiskAnalytics(candles),
    };

    stateStore.setJson(MARKET_NAMESPACE, cacheKey, response, MARKET_CACHE_TTL_MS, 120);
    return response;
  } catch (err) {
    const stale = stateStore.getJsonAllowStale<MarketHistoryResponse>(MARKET_NAMESPACE, cacheKey);
    if (stale?.value) {
      return { ...stale.value, freshness: 'cached' };
    }
    if (err instanceof MarketServiceError) throw err;
    throw new MarketServiceError(`Unable to fetch market data for ${entry.symbol}.`, 502, 'MARKET_FETCH_FAILED');
  }
}

function pearsonCorrelation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  const meanA = a.slice(0, n).reduce((acc, v) => acc + v, 0) / n;
  const meanB = b.slice(0, n).reduce((acc, v) => acc + v, 0) / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const denom = Math.sqrt(denA * denB);
  return denom > 0 ? round(num / denom, 3) : 0;
}

export async function computePortfolioRisk(input: {
  holdings: Array<{ symbol: string; weight: number }>;
  range?: '3mo' | '6mo' | '1y';
}): Promise<PortfolioRiskResponse> {
  const range = input.range ?? '6mo';
  const cleaned = input.holdings
    .slice(0, 8)
    .filter((h) => isValidStockSymbol(h.symbol) && Number.isFinite(h.weight) && h.weight > 0);

  if (cleaned.length < 2) {
    throw new MarketServiceError('Select at least 2 valid symbols with positive weights.', 400, 'INVALID_PORTFOLIO');
  }

  const totalWeight = cleaned.reduce((acc, h) => acc + h.weight, 0);
  const normalized = cleaned.map((h) => ({
    symbol: h.symbol.trim().toUpperCase(),
    weight: h.weight / totalWeight,
  }));

  const histories = await Promise.all(normalized.map((h) => getMarketHistory(h.symbol, range)));

  // Align common trading dates chronologically across all holdings
  const dateMaps = histories.map((h) => new Map(h.candles.map((c) => [c.date, c.close])));
  let commonDates = histories[0].candles.map((c) => c.date);
  for (let i = 1; i < dateMaps.length; i++) {
    commonDates = commonDates.filter((d) => dateMaps[i].has(d));
  }
  commonDates.sort();

  if (commonDates.length < 15) {
    throw new MarketServiceError('Not enough overlapping trading days across selected holdings.', 422, 'INSUFFICIENT_OVERLAP');
  }

  const assetReturns: number[][] = histories.map((_, idx) => {
    const map = dateMaps[idx];
    const rets: number[] = [];
    for (let t = 1; t < commonDates.length; t++) {
      const prev = map.get(commonDates[t - 1])!;
      const curr = map.get(commonDates[t])!;
      rets.push(prev > 0 ? (curr - prev) / prev : 0);
    }
    return rets;
  });

  const numDays = commonDates.length - 1;
  const portfolioDailyReturns: number[] = [];
  let equityCurve = 1.0;
  let peakEquity = 1.0;
  let maxDrawdown = 0;

  for (let t = 0; t < numDays; t++) {
    let dayRet = 0;
    for (let i = 0; i < normalized.length; i++) {
      dayRet += normalized[i].weight * assetReturns[i][t];
    }
    portfolioDailyReturns.push(dayRet);
    equityCurve *= 1 + dayRet;
    if (equityCurve > peakEquity) peakEquity = equityCurve;
    const dd = peakEquity > 0 ? (peakEquity - equityCurve) / peakEquity : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  const meanDaily = portfolioDailyReturns.reduce((acc, r) => acc + r, 0) / numDays;
  const variance =
    portfolioDailyReturns.reduce((acc, r) => acc + (r - meanDaily) ** 2, 0) / Math.max(1, numDays - 1);
  const dailyStd = Math.sqrt(Math.max(0, variance));
  const portAnnReturn = meanDaily * 252;
  const portAnnVol = dailyStd * Math.sqrt(252);
  const portSharpe = portAnnVol > 0 ? (portAnnReturn - INDIA_RISK_FREE_RATE) / portAnnVol : 0;

  const sortedPort = [...portfolioDailyReturns].sort((a, b) => a - b);
  const var95 = Math.abs(Math.min(0, sortedPort[Math.floor(sortedPort.length * 0.05)] ?? 0));

  const weightedIndividualVol = histories.reduce(
    (acc, h, idx) => acc + normalized[idx].weight * (h.risk.annualizedVolatilityPct / 100),
    0
  );
  const diversificationRatio = portAnnVol > 0 ? weightedIndividualVol / portAnnVol : 1;

  const correlationMatrix = histories.map((hA, i) => {
    const values: Record<string, number> = {};
    histories.forEach((hB, j) => {
      values[hB.symbol] = i === j ? 1 : pearsonCorrelation(assetReturns[i], assetReturns[j]);
    });
    return { symbol: hA.symbol, values };
  });

  return {
    retrievedAt: new Date().toISOString(),
    range,
    riskFreeRatePct: round(INDIA_RISK_FREE_RATE * 100, 2),
    alignedTradingDays: commonDates.length,
    holdings: histories.map((h, idx) => ({
      symbol: h.symbol,
      name: h.name,
      weight: round(normalized[idx].weight * 100, 1),
      annualizedReturnPct: h.risk.annualizedReturnPct,
      annualizedVolatilityPct: h.risk.annualizedVolatilityPct,
      maxDrawdownPct: h.risk.maxDrawdownPct,
    })),
    portfolio: {
      annualizedReturnPct: round(portAnnReturn * 100, 2),
      annualizedVolatilityPct: round(portAnnVol * 100, 2),
      sharpeRatio: round(portSharpe, 2),
      maxDrawdownPct: round(maxDrawdown * 100, 2),
      valueAtRisk95Pct: round(var95 * 100, 2),
      diversificationRatio: round(diversificationRatio, 2),
    },
    correlationMatrix,
  };
}
