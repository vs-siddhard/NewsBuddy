import express from 'express';
import { z } from 'zod';
import {
  clampNumber,
  cleanString,
  createRateLimiter,
  getEnvSummary,
  isValidStockSymbol,
  requestIdMiddleware,
  securityHeadersMiddleware,
  validateBody,
} from './middleware/security.ts';
import { getTelemetrySnapshot, telemetryMiddleware, usageStats } from './middleware/telemetry.ts';
import { stateStore } from './store/stateStore.ts';
import {
  findRelevantArticles,
  getAllCachedArticles,
  getArticleById,
  getNews,
  refreshNews,
} from './newsService.ts';
import {
  AiServiceError,
  chatAboutTopic,
  generateBriefing,
  generateMarketSynthesis,
  generateStoryArc,
  generateVernacular,
  generateVideoScript,
  summariseArticle,
  summariseArticlesBatch,
} from './geminiService.ts';
import { getLiveTicker } from './tickerService.ts';
import {
  BSE_NSE_CATALOG,
  MarketServiceError,
  computePortfolioRisk,
  getMarketHistory,
} from './marketService.ts';
import { generateMarketForecast } from './forecastService.ts';
import { evaluateRankingMetrics, rankRecommendedArticles } from './recommendationService.ts';

const summariseSchema = z.object({
  title: z.string().min(1).max(280),
  description: z.string().max(500).optional(),
  publisher: z.string().max(80).optional(),
  publishedAt: z.string().nullable().optional(),
  profession: z.string().max(40).optional(),
});

const summariseBatchSchema = z.object({
  articles: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        title: z.string().min(1).max(280),
        description: z.string().max(500).optional(),
        publisher: z.string().max(80).optional(),
        publishedAt: z.string().nullable().optional(),
      })
    )
    .min(1)
    .max(6),
  profession: z.string().max(40).optional(),
});

const querySchema = z.object({
  query: z.string().min(1).max(200),
});

const chatSchema = z.object({
  topic: z.string().max(200).optional().default(''),
  question: z.string().min(1).max(500),
});

const videoScriptSchema = z.object({
  content: z.string().min(1).max(3000),
  language: z.enum(['en-IN', 'hi-IN', 'ta-IN', 'te-IN', 'bn-IN']).optional().default('en-IN'),
});

const vernacularSchema = z.object({
  text: z.string().min(1).max(3000),
});

const recommendedNewsSchema = z.object({
  consent: z.boolean(),
  profession: z.string().max(40).optional(),
  preferredCategories: z.array(z.string().max(32)).max(10).optional(),
  savedCategories: z.array(z.string().max(32)).max(50).optional(),
  savedKeywords: z.array(z.string().max(40)).max(40).optional(),
  limit: z.number().int().min(1).max(30).optional(),
});

const evaluateRecsSchema = z.object({
  rankedIds: z.array(z.string().min(1).max(64)).min(1).max(100),
  relevantIds: z.array(z.string().min(1).max(64)).max(100),
  k: z.number().int().min(1).max(50).optional().default(10),
});

const portfolioRiskSchema = z.object({
  range: z.enum(['3mo', '6mo', '1y']).optional().default('6mo'),
  holdings: z
    .array(
      z.object({
        symbol: z.string().min(1).max(20),
        weight: z.number().positive().max(100),
      })
    )
    .min(2)
    .max(8),
});

const marketSynthesisSchema = z.object({
  symbol: z.string().min(1).max(20),
  range: z.enum(['3mo', '6mo', '1y']).optional().default('6mo'),
});

function parseMarketRange(raw: unknown): '3mo' | '6mo' | '1y' {
  if (raw === '3mo' || raw === '6mo' || raw === '1y') return raw;
  return '6mo';
}

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);

  app.use(requestIdMiddleware());
  app.use(securityHeadersMiddleware());
  app.use(telemetryMiddleware());
  app.use(express.json({ limit: '64kb' }));

  const aiRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 40,
    keyPrefix: 'ai',
  });

  const refreshRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 10,
    keyPrefix: 'news-refresh',
  });

  const marketRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 30,
    keyPrefix: 'markets',
  });

  const forecastRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 20,
    keyPrefix: 'forecast',
  });

  // --- HEALTH & EMPIRICAL TELEMETRY ---
  app.get('/api/health', (_req, res) => {
    const env = getEnvSummary();
    const telemetry = getTelemetrySnapshot();
    res.json({
      status: 'ok',
      service: 'NewsBuddy 2.0 API',
      timestamp: new Date().toISOString(),
      store: stateStore.getInfo(),
      capabilities: {
        newsRss: true,
        ai: env.geminiConfigured,
        gnews: env.gnewsConfigured,
        newsApi: env.newsApiConfigured,
        marketData: true,
        licensedMarketProvider: env.marketProviderConfigured,
        marketProvider: env.marketProvider,
        forecasting: true,
        forecastEngine: env.forecastMicroserviceConfigured ? 'python-microservice' : 'nodejs-walk-forward',
        recommendations: true,
      },
      usage: usageStats,
      telemetry: {
        uptimeSec: telemetry.uptimeSec,
        latencyMs: telemetry.latencyMs,
        cacheHitRatios: telemetry.cacheHitRatios,
      },
    });
  });

  app.get('/api/telemetry', (_req, res) => {
    res.json({
      timestamp: new Date().toISOString(),
      store: stateStore.getInfo(),
      ...getTelemetrySnapshot(),
    });
  });

  // --- NEWS & CONTENT-BASED RECOMMENDATIONS ---
  app.get('/api/news', async (req, res) => {
    try {
      const category = cleanString(req.query.category, 32) || 'all';
      const q = cleanString(req.query.q, 120);
      const page = clampNumber(req.query.page, 1, 50, 1);
      const limit = clampNumber(req.query.limit, 1, 50, 18);

      const data = await getNews({ category, q, page, limit });
      res.json(data);
    } catch {
      res.status(502).json({
        error: 'Unable to retrieve news feeds right now. Please try again shortly.',
      });
    }
  });

  app.get('/api/news/search', async (req, res) => {
    try {
      const q = cleanString(req.query.q, 120);
      const category = cleanString(req.query.category, 32) || 'all';
      const page = clampNumber(req.query.page, 1, 50, 1);
      const limit = clampNumber(req.query.limit, 1, 50, 18);

      const data = await getNews({ category, q, page, limit });
      res.json(data);
    } catch {
      res.status(502).json({ error: 'News search failed.' });
    }
  });

  app.post('/api/news/recommended', validateBody(recommendedNewsSchema), async (req, res) => {
    try {
      await getNews({ limit: 1 });
      const articles = getAllCachedArticles();
      const ranked = rankRecommendedArticles(articles, req.body);
      res.json(ranked);
    } catch {
      res.status(502).json({ error: 'Unable to compute recommended feed.' });
    }
  });

  app.post('/api/recommendations/evaluate', validateBody(evaluateRecsSchema), (req, res) => {
    const { rankedIds, relevantIds, k } = req.body;
    const metrics = evaluateRankingMetrics(rankedIds, relevantIds, k);
    res.json(metrics);
  });

  app.get('/api/news/:id', async (req, res) => {
    const id = cleanString(req.params.id, 64);
    let article = getArticleById(id);
    if (!article) {
      await getNews({ limit: 1 });
      article = getArticleById(id);
    }
    if (!article) {
      res.status(404).json({ error: 'Article not found in current feed cache.' });
      return;
    }
    res.json({ article });
  });

  app.post('/api/news/refresh', refreshRateLimit, async (_req, res) => {
    try {
      const data = await refreshNews();
      res.json(data);
    } catch {
      res.status(502).json({ error: 'Failed to refresh news feeds.' });
    }
  });

  // --- LIVE TICKER & BSE/NSE MARKET INTELLIGENCE ---
  app.get('/api/ticker', async (_req, res) => {
    try {
      const data = await getLiveTicker();
      res.json(data);
    } catch {
      res.json({
        ok: false,
        source: null,
        freshness: 'unavailable',
        retrievedAt: new Date().toISOString(),
        items: [],
        error: 'Market ticker temporarily unavailable',
      });
    }
  });

  app.get('/api/markets/catalog', (_req, res) => {
    res.json({
      exchanges: ['NSE', 'BSE'],
      items: BSE_NSE_CATALOG,
    });
  });

  app.get('/api/markets/history/:symbol', marketRateLimit, async (req, res) => {
    try {
      const symbol = cleanString(req.params.symbol, 20).toUpperCase();
      if (!isValidStockSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid stock symbol format.', code: 'INVALID_SYMBOL' });
        return;
      }
      const range = parseMarketRange(req.query.range);
      const data = await getMarketHistory(symbol, range);
      res.json(data);
    } catch (err) {
      if (err instanceof MarketServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(502).json({ error: 'Failed to load market history.', code: 'MARKET_ERROR' });
    }
  });

  app.post('/api/markets/portfolio-risk', marketRateLimit, validateBody(portfolioRiskSchema), async (req, res) => {
    try {
      const result = await computePortfolioRisk(req.body);
      res.json(result);
    } catch (err) {
      if (err instanceof MarketServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(502).json({ error: 'Failed to compute portfolio risk analytics.', code: 'PORTFOLIO_RISK_ERROR' });
    }
  });

  // --- CHRONOLOGICALLY VALIDATED WALK-FORWARD FORECASTING ---
  app.get('/api/forecast/:symbol', forecastRateLimit, async (req, res) => {
    try {
      const symbol = cleanString(req.params.symbol, 20).toUpperCase();
      if (!isValidStockSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid stock symbol format.', code: 'INVALID_SYMBOL' });
        return;
      }
      const range = parseMarketRange(req.query.range);
      const horizonDays = clampNumber(req.query.horizon, 3, 14, 7);
      const result = await generateMarketForecast({ symbol, range, horizonDays });
      res.json(result);
    } catch (err) {
      if (err instanceof MarketServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      const message = err instanceof Error ? err.message : 'Forecasting failed.';
      res.status(422).json({ error: message, code: 'FORECAST_ERROR' });
    }
  });

  // --- AI ENDPOINTS (Server-Side Gemini Only, Retrieve-Then-Generate Grounded) ---
  function handleAiError(res: express.Response, err: unknown) {
    if (err instanceof AiServiceError) {
      if (err.retryAfterSec) {
        res.setHeader('Retry-After', String(err.retryAfterSec));
      }
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        ...(err.retryAfterSec ? { retryAfterSec: err.retryAfterSec } : {}),
      });
      return;
    }
    res.status(500).json({ error: 'Unexpected AI service error.', code: 'AI_INTERNAL' });
  }

  app.post('/api/ai/summarise', aiRateLimit, validateBody(summariseSchema), async (req, res) => {
    try {
      const body = req.body;
      const result = await summariseArticle({
        title: cleanString(body.title, 280),
        description: cleanString(body.description, 500),
        publisher: cleanString(body.publisher, 80),
        publishedAt: typeof body.publishedAt === 'string' ? body.publishedAt : null,
        profession: cleanString(body.profession, 40) || 'investor',
      });
      res.json(result);
    } catch (err) {
      handleAiError(res, err);
    }
  });

  app.post('/api/ai/summarise-batch', aiRateLimit, validateBody(summariseBatchSchema), async (req, res) => {
    try {
      const body = req.body;
      const result = await summariseArticlesBatch({
        articles: body.articles,
        profession: cleanString(body.profession, 40) || 'investor',
      });
      res.json(result);
    } catch (err) {
      handleAiError(res, err);
    }
  });

  app.post('/api/ai/briefing', aiRateLimit, validateBody(querySchema), async (req, res) => {
    try {
      const query = cleanString(req.body.query, 200);
      await getNews({ limit: 1 });
      const relevant = findRelevantArticles(query, 6);
      const result = await generateBriefing({ query, articles: relevant });
      res.json(result);
    } catch (err) {
      handleAiError(res, err);
    }
  });

  app.post('/api/ai/chat', aiRateLimit, validateBody(chatSchema), async (req, res) => {
    try {
      const topic = cleanString(req.body.topic, 200);
      const question = cleanString(req.body.question, 500);
      await getNews({ limit: 1 });
      const relevant = findRelevantArticles(`${topic} ${question}`, 5);
      const result = await chatAboutTopic({ topic, question, articles: relevant });
      res.json(result);
    } catch (err) {
      handleAiError(res, err);
    }
  });

  app.post('/api/ai/video-script', aiRateLimit, validateBody(videoScriptSchema), async (req, res) => {
    try {
      const content = cleanString(req.body.content, 3000);
      const language = cleanString(req.body.language, 16) || 'en-IN';
      const result = await generateVideoScript({ content, language });
      res.json(result);
    } catch (err) {
      handleAiError(res, err);
    }
  });

  app.post('/api/ai/story-arc', aiRateLimit, validateBody(querySchema), async (req, res) => {
    try {
      const query = cleanString(req.body.query, 200);
      await getNews({ limit: 1 });
      const relevant = findRelevantArticles(query, 8);
      const result = await generateStoryArc({ query, articles: relevant });
      res.json(result);
    } catch (err) {
      handleAiError(res, err);
    }
  });

  app.post('/api/ai/vernacular', aiRateLimit, validateBody(vernacularSchema), async (req, res) => {
    try {
      const text = cleanString(req.body.text, 3000);
      const result = await generateVernacular({ text });
      res.json(result);
    } catch (err) {
      handleAiError(res, err);
    }
  });

  app.post('/api/ai/market-synthesis', aiRateLimit, validateBody(marketSynthesisSchema), async (req, res) => {
    try {
      const symbol = cleanString(req.body.symbol, 20).toUpperCase();
      if (!isValidStockSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid stock symbol format.', code: 'INVALID_SYMBOL' });
        return;
      }
      const range = parseMarketRange(req.body.range);
      const [history] = await Promise.all([getMarketHistory(symbol, range), getNews({ limit: 1 })]);
      const baseQuery = history.name.replace(/\s+(Ltd|Index)$/i, '');
      const relevant = findRelevantArticles(`${baseQuery} ${history.sector}`, 5);
      const synthesis = await generateMarketSynthesis({
        symbol: history.symbol,
        name: history.name,
        latestClose: history.latestPrice,
        changePercent: history.changePercent,
        rsi14: history.indicators.latest.rsi14,
        macdSignal: history.indicators.latest.macdRegime,
        annualizedVolatilityPct: history.risk.annualizedVolatilityPct,
        articles: relevant,
      });
      res.json({
        ...synthesis,
        sources: relevant.map((a) => ({
          title: a.title,
          publisher: a.publisher,
          url: a.url,
          publishedAt: a.publishedAt,
        })),
      });
    } catch (err) {
      if (err instanceof MarketServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      handleAiError(res, err);
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.', code: 'NOT_FOUND' });
  });

  // Centralized error middleware for malformed JSON payloads and unexpected errors
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = (err as { status?: number; statusCode?: number })?.status ??
      (err as { statusCode?: number })?.statusCode ??
      500;
    if (status === 400 && err instanceof SyntaxError) {
      res.status(400).json({ error: 'Malformed JSON request body.', code: 'INVALID_JSON' });
      return;
    }
    if (status === 413) {
      res.status(413).json({ error: 'Request payload exceeds 64KB limit.', code: 'PAYLOAD_TOO_LARGE' });
      return;
    }
    res.status(500).json({ error: 'Internal server error.', code: 'INTERNAL_ERROR' });
  });

  return app;
}
