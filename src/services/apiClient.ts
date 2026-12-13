export interface ClientNewsArticle {
  id: string;
  title: string;
  description: string;
  publisher: string;
  author: string | null;
  url: string;
  publishedAt: string | null;
  retrievedAt: string;
  category: string;
  keywords: string[];
  imageUrl: string | null;
  sourceType: 'rss' | 'gnews' | 'newsapi';
}

export interface ClientNewsFeedResponse {
  articles: ClientNewsArticle[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  cacheStatus: 'fresh' | 'cached' | 'stale_fallback' | 'error';
  lastRefreshedAt: string | null;
  sourcesSucceeded: number;
  sourcesFailed: number;
  errorMessage?: string;
}

export interface ClientScoredArticle {
  article: ClientNewsArticle;
  score: number;
  breakdown: {
    categoryAffinity: number;
    recency: number;
    professionFit: number;
    diversityAdjustment: number;
  };
  reasons: string[];
}

export interface ClientRecommendedResponse {
  consentApplied: boolean;
  strategy: 'consent-personalized-mmr' | 'chronological-default';
  totalEvaluated: number;
  items: ClientScoredArticle[];
}

export interface ApiHealthResponse {
  status: string;
  service: string;
  timestamp: string;
  capabilities: {
    newsRss: boolean;
    ai: boolean;
    gnews: boolean;
    newsApi?: boolean;
    marketData: boolean;
    licensedMarketProvider?: boolean;
    marketProvider?: string;
    forecasting?: boolean;
    recommendations?: boolean;
  };
}

export interface ClientTickerResponse {
  ok: boolean;
  source: string | null;
  freshness?: 'live' | 'delayed' | 'cached' | 'unavailable';
  retrievedAt: string;
  items: Array<{
    symbol: string;
    price: number;
    changePercent: number;
    market?: 'NSE' | 'BSE' | 'CRYPTO';
    currency?: 'INR' | 'USD';
  }>;
  error?: string;
}

export interface ClientStockCatalogItem {
  symbol: string;
  name: string;
  exchange: 'NSE' | 'BSE';
  sector: string;
  currency: 'INR';
}

export interface ClientOhlcvCandle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ClientMarketHistoryResponse {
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
  candles: ClientOhlcvCandle[];
  indicators: {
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
      macdRegime: string;
      bollingerPosition: string;
    };
  };
  risk: {
    tradingDays: number;
    periodReturnPct: number;
    annualizedReturnPct: number;
    annualizedVolatilityPct: number;
    sharpeRatio: number;
    maxDrawdownPct: number;
    valueAtRisk95Pct: number;
    positiveDaysPct: number;
  };
}

export interface ClientForecastResponse {
  symbol: string;
  name: string;
  engine: string;
  validationMethod: string;
  trainingWindowMin: number;
  validationSteps: number;
  horizonDays: number;
  selectedModel: string;
  benchmarks: Array<{
    model: string;
    mae: number;
    rmse: number;
    mapePct: number;
    directionalAccuracyPct: number;
    residualStd: number;
    sampleCount: number;
  }>;
  lastClose: number;
  lastDate: string;
  forecast: Array<{
    step: number;
    date: string;
    predicted: number;
    lower90: number;
    upper90: number;
    lower95: number;
    upper95: number;
  }>;
  disclaimer: string;
  generatedAt: string;
}

export interface ClientPortfolioRiskResponse {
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

export interface ClientMarketSynthesisResponse {
  technicalReadout: string;
  newsCatalystSummary: string;
  riskFactors: string[];
  stance: 'Constructive' | 'Balanced' | 'Cautious';
  sources: Array<{ title: string; publisher: string; url: string; publishedAt: string | null }>;
}

export interface VideoScene {
  headline: string;
  subtitle: string;
  narration: string;
  duration: number;
  keyword: string;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      (payload && typeof payload.error === 'string' && payload.error) ||
      `Request failed (HTTP ${response.status})`;
    const err = new Error(message) as Error & { status?: number; code?: string; retryAfterSec?: number };
    err.status = response.status;
    err.code = typeof payload?.code === 'string' ? payload.code : undefined;
    err.retryAfterSec = typeof payload?.retryAfterSec === 'number' ? payload.retryAfterSec : undefined;
    throw err;
  }

  return payload as T;
}

export function fetchHealth(): Promise<ApiHealthResponse> {
  return requestJson<ApiHealthResponse>('/api/health');
}

export function fetchNewsFeed(params: {
  category?: string;
  q?: string;
  page?: number;
  limit?: number;
}): Promise<ClientNewsFeedResponse> {
  const search = new URLSearchParams();
  if (params.category && params.category !== 'all') search.set('category', params.category);
  if (params.q) search.set('q', params.q);
  if (params.page) search.set('page', String(params.page));
  if (params.limit) search.set('limit', String(params.limit));
  return requestJson<ClientNewsFeedResponse>(`/api/news?${search.toString()}`);
}

export function fetchRecommendedNews(payload: {
  consent: boolean;
  profession?: string;
  preferredCategories?: string[];
  savedCategories?: string[];
  savedKeywords?: string[];
  limit?: number;
}): Promise<ClientRecommendedResponse> {
  return requestJson<ClientRecommendedResponse>('/api/news/recommended', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function refreshNewsFeed(): Promise<ClientNewsFeedResponse> {
  return requestJson<ClientNewsFeedResponse>('/api/news/refresh', { method: 'POST' });
}

export function fetchTicker(): Promise<ClientTickerResponse> {
  return requestJson<ClientTickerResponse>('/api/ticker');
}

export function fetchMarketCatalog(): Promise<{ exchanges: string[]; items: ClientStockCatalogItem[] }> {
  return requestJson<{ exchanges: string[]; items: ClientStockCatalogItem[] }>('/api/markets/catalog');
}

export function fetchMarketHistory(symbol: string, range: '3mo' | '6mo' | '1y' = '6mo'): Promise<ClientMarketHistoryResponse> {
  return requestJson<ClientMarketHistoryResponse>(
    `/api/markets/history/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}`
  );
}

export function fetchMarketForecast(
  symbol: string,
  range: '3mo' | '6mo' | '1y' = '6mo',
  horizon = 7
): Promise<ClientForecastResponse> {
  return requestJson<ClientForecastResponse>(
    `/api/forecast/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}&horizon=${horizon}`
  );
}

export function apiComputePortfolioRisk(payload: {
  range: '3mo' | '6mo' | '1y';
  holdings: Array<{ symbol: string; weight: number }>;
}): Promise<ClientPortfolioRiskResponse> {
  return requestJson<ClientPortfolioRiskResponse>('/api/markets/portfolio-risk', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function apiGenerateMarketSynthesis(symbol: string, range: '3mo' | '6mo' | '1y' = '6mo') {
  return requestJson<ClientMarketSynthesisResponse>('/api/ai/market-synthesis', {
    method: 'POST',
    body: JSON.stringify({ symbol, range }),
  });
}

export function apiSummariseArticle(payload: {
  title: string;
  description?: string;
  publisher?: string;
  publishedAt?: string | null;
  profession: string;
}) {
  return requestJson<{
    summary: string;
    whyMatters: string;
    impact: number;
    sentiment: string;
  }>('/api/ai/summarise', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function apiSummariseBatch(payload: {
  articles: Array<{
    id: string;
    title: string;
    description?: string;
    publisher?: string;
    publishedAt?: string | null;
  }>;
  profession: string;
}) {
  return requestJson<{
    items: Array<{
      id: string;
      summary: string;
      whyMatters: string;
      impact: number;
      sentiment: string;
    }>;
  }>('/api/ai/summarise-batch', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function apiGenerateBriefing(query: string) {
  return requestJson<{
    headline: string;
    summary: string;
    insights: string[];
    contraA: string;
    contraB: string;
    sources?: Array<{ title: string; publisher: string; url: string; publishedAt: string | null }>;
  }>('/api/ai/briefing', {
    method: 'POST',
    body: JSON.stringify({ query }),
  });
}

export function apiChatAboutTopic(topic: string, question: string) {
  return requestJson<{
    answer: string;
    sources?: Array<{ title: string; publisher: string; url: string; publishedAt: string | null }>;
  }>('/api/ai/chat', {
    method: 'POST',
    body: JSON.stringify({ topic, question }),
  });
}

export function apiGenerateVideoScript(content: string, language: string) {
  return requestJson<{
    scenes: VideoScene[];
  }>('/api/ai/video-script', {
    method: 'POST',
    body: JSON.stringify({ content, language }),
  });
}

export function apiGenerateStoryArc(query: string) {
  return requestJson<{
    sentiment: number[];
    timeline: Array<{ date: string; event: string; publisher?: string; sourceUrl?: string }>;
    entities: Array<{ name: string; mentions: number; sentiment: string }>;
    predictions: string[];
    sentimentDistribution: { positive: number; neutral: number; negative: number };
    groundedArticleCount?: number;
  }>('/api/ai/story-arc', {
    method: 'POST',
    body: JSON.stringify({ query }),
  });
}

export function apiGenerateVernacular(text: string) {
  return requestJson<{
    hi: { title: string; content: string; context: string };
    ta: { title: string; content: string; context: string };
    te: { title: string; content: string; context: string };
    bn: { title: string; content: string; context: string };
  }>('/api/ai/vernacular', {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
}
