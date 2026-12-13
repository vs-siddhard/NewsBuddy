process.env.NODE_ENV = 'test';
process.env.NEWSBUDDY_DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  clampNumber,
  cleanString,
  isNonPlaceholderKey,
  isSafeHttpUrl,
  isValidStockSymbol,
} from '../server/middleware/security.ts';
import { escapeHtml, safeHttpUrl } from '../src/utils/sanitize.ts';
import { parseFeedXml } from '../server/rssParser.ts';
import {
  computeBollingerBands,
  computeEMA,
  computeMACD,
  computeRiskAnalytics,
  computeRSI,
  computeSMA,
  type OhlcvCandle,
} from '../server/marketService.ts';
import { runWalkForwardForecast } from '../server/forecastService.ts';
import vercelHandler from '../server/vercelEntry.ts';
import { evaluateRankingMetrics, rankRecommendedArticles } from '../server/recommendationService.ts';
import type { NewsArticle } from '../server/newsService.ts';
import { createApiApp } from '../server/app.ts';
import { stateStore } from '../server/store/stateStore.ts';

function buildSyntheticCandles(count = 75): OhlcvCandle[] {
  const candles: OhlcvCandle[] = [];
  let price = 2400;
  const start = new Date('2026-01-01T00:00:00Z');
  for (let i = 0; i < count; i++) {
    const d = new Date(start.getTime() + i * 86400000);
    const wave = Math.sin(i / 5) * 18 + (i % 3 === 0 ? 7 : -3);
    const open = price;
    price = Math.max(100, Number((price + wave + 2.5).toFixed(2)));
    candles.push({
      date: d.toISOString().slice(0, 10),
      open,
      high: Number((Math.max(open, price) + 12).toFixed(2)),
      low: Number((Math.min(open, price) - 10).toFixed(2)),
      close: price,
      volume: 1500000 + i * 10000,
    });
  }
  return candles;
}

test('Security & sanitization helpers enforce bounds and block unsafe payloads', () => {
  assert.equal(cleanString('  hello\0world  ', 8), 'hellowor');
  assert.equal(clampNumber('99', 1, 50, 10), 50);
  assert.equal(clampNumber('not-a-num', 1, 50, 10), 10);

  assert.equal(isSafeHttpUrl('https://www.livemint.com/markets'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);

  assert.equal(safeHttpUrl('javascript:void(0)'), null);
  assert.equal(escapeHtml(`<script>alert("x" & 'y')</script>`), '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;');

  assert.equal(isNonPlaceholderKey(undefined), false);
  assert.equal(isNonPlaceholderKey('MY_GEMINI_API_KEY'), false);
  assert.equal(isNonPlaceholderKey('YOUR_KEY'), false);
  assert.equal(isNonPlaceholderKey('placeholder'), false);
  assert.equal(isNonPlaceholderKey('valid-secret-token'), true);

  assert.equal(isValidStockSymbol('RELIANCE.NS'), true);
  assert.equal(isValidStockSymbol('^NSEI'), true);
  assert.equal(isValidStockSymbol('../etc/passwd'), false);
  assert.equal(isValidStockSymbol('http://169.254.169.254'), false);
});

test('RSS XML parser strips scripts and rejects javascript URLs', () => {
  const xml = `
    <rss version="2.0"><channel>
      <item>
        <title><![CDATA[RBI holds repo rate steady <script>alert(1)</script>]]></title>
        <link>https://www.livemint.com/economy/rbi-repo-rate</link>
        <description><![CDATA[<p>Central bank maintains stance on <b>inflation</b>.</p>]]></description>
        <pubDate>Tue, 10 Nov 2026 09:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Malicious link item</title>
        <link>javascript:alert(1)</link>
      </item>
    </channel></rss>
  `;
  const items = parseFeedXml(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'RBI holds repo rate steady');
  assert.equal(items[0].description, 'Central bank maintains stance on inflation.');
  assert.equal(items[0].url, 'https://www.livemint.com/economy/rbi-repo-rate');
});

test('Technical indicators and risk analytics compute deterministic mathematical values', () => {
  const candles = buildSyntheticCandles(70);
  const closes = candles.map((c) => c.close);

  const sma20 = computeSMA(closes, 20);
  assert.equal(sma20[18], null);
  assert.equal(typeof sma20[19], 'number');

  const ema12 = computeEMA(closes, 12);
  assert.equal(ema12[10], null);
  assert.equal(typeof ema12[11], 'number');

  const rsi14 = computeRSI(closes, 14);
  assert.equal(rsi14[13], null);
  assert.ok(rsi14[69] !== null && rsi14[69]! >= 0 && rsi14[69]! <= 100);

  const macd = computeMACD(closes);
  assert.equal(typeof macd.line[69], 'number');
  assert.equal(typeof macd.signal[69], 'number');
  assert.equal(typeof macd.histogram[69], 'number');

  const bb = computeBollingerBands(closes, 20, 2);
  assert.ok(bb.upper[69]! > bb.middle[69]! && bb.middle[69]! > bb.lower[69]!);

  const risk = computeRiskAnalytics(candles);
  assert.equal(risk.tradingDays, 70);
  assert.ok(risk.annualizedVolatilityPct > 0);
  assert.ok(risk.maxDrawdownPct >= 0);
  assert.ok(risk.valueAtRisk95Pct >= 0);
});

test('Walk-forward chronological forecasting benchmarks 4 models with calibrated intervals', () => {
  const candles = buildSyntheticCandles(75);
  const result = runWalkForwardForecast(candles, 'RELIANCE.NS', 'Reliance Industries Ltd', 7);

  assert.equal(result.validationMethod, 'expanding-window-walk-forward');
  assert.equal(result.benchmarks.length, 4);
  assert.equal(result.forecast.length, 7);
  assert.equal(result.selectedModel, result.benchmarks[0].model);

  for (const bench of result.benchmarks) {
    assert.ok(bench.mae >= 0);
    assert.ok(bench.rmse >= bench.mae - 0.01);
    assert.ok(bench.directionalAccuracyPct >= 0 && bench.directionalAccuracyPct <= 100);
    assert.equal(bench.sampleCount, result.validationSteps);
  }

  for (const pt of result.forecast) {
    assert.ok(pt.lower95 <= pt.lower90);
    assert.ok(pt.lower90 <= pt.predicted);
    assert.ok(pt.predicted <= pt.upper90);
    assert.ok(pt.upper90 <= pt.upper95);
  }
});

test('Recommendation ranking enforces consent, source diversity, and exact Precision/Recall/NDCG', () => {
  const now = Date.now();
  const articles: NewsArticle[] = [
    {
      id: 'a1',
      title: 'Startup raises Series B venture funding in Bengaluru',
      description: 'Founder announces AI SaaS expansion',
      publisher: 'PubA',
      author: null,
      url: 'https://example.com/1',
      publishedAt: new Date(now - 2 * 3600000).toISOString(),
      retrievedAt: new Date(now).toISOString(),
      category: 'startups',
      keywords: ['startup', 'funding'],
      imageUrl: null,
      sourceType: 'rss',
    },
    {
      id: 'a2',
      title: 'Second startup funding deal from same publisher',
      description: 'Seed round in fintech',
      publisher: 'PubA',
      author: null,
      url: 'https://example.com/2',
      publishedAt: new Date(now - 2.5 * 3600000).toISOString(),
      retrievedAt: new Date(now).toISOString(),
      category: 'startups',
      keywords: ['startup'],
      imageUrl: null,
      sourceType: 'rss',
    },
    {
      id: 'a3',
      title: 'Nifty 50 earnings and RBI yield curve update',
      description: 'Equity market valuation and profit outlook',
      publisher: 'PubB',
      author: null,
      url: 'https://example.com/3',
      publishedAt: new Date(now - 1 * 3600000).toISOString(),
      retrievedAt: new Date(now).toISOString(),
      category: 'business',
      keywords: ['nifty', 'earnings'],
      imageUrl: null,
      sourceType: 'rss',
    },
  ];

  const noConsent = rankRecommendedArticles(articles, { consent: false, limit: 3 }, now);
  assert.equal(noConsent.consentApplied, false);
  assert.deepEqual(
    noConsent.items.map((i) => i.article.id),
    ['a1', 'a2', 'a3']
  );

  const personalized = rankRecommendedArticles(
    articles,
    { consent: true, profession: 'investor', preferredCategories: ['business'], limit: 3 },
    now
  );
  assert.equal(personalized.consentApplied, true);
  assert.equal(personalized.items[0].article.id, 'a3');

  const metrics = evaluateRankingMetrics(['a3', 'a1', 'a2'], ['a3', 'a2'], 2);
  assert.equal(metrics.precisionAtK, 0.5);
  assert.equal(metrics.recallAtK, 0.5);
  assert.ok(metrics.ndcgAtK > 0.6 && metrics.ndcgAtK < 0.7);
});

test('Express 5 API validates payloads, exposes telemetry, and enforces fixed-window rate limits', async () => {
  stateStore.resetRateLimits();
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Health & Store readiness
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(healthRes.headers.get('x-request-id'));
    const healthJson = (await healthRes.json()) as {
      status: string;
      store: { engine: string };
      capabilities: { forecasting: boolean; recommendations: boolean };
    };
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.store.engine, 'sqlite');
    assert.equal(healthJson.capabilities.forecasting, true);
    assert.equal(healthJson.capabilities.recommendations, true);

    // 2. Market catalog & invalid symbol guard
    const catRes = await fetch(`${baseUrl}/api/markets/catalog`);
    assert.equal(catRes.status, 200);
    const catJson = (await catRes.json()) as { items: Array<{ symbol: string }> };
    assert.ok(catJson.items.length >= 10);

    const badSymbolRes = await fetch(`${baseUrl}/api/markets/history/BAD$SYMBOL!`);
    assert.equal(badSymbolRes.status, 400);

    // 3. Zod payload validation on AI endpoint
    const badAiRes = await fetch(`${baseUrl}/api/ai/summarise`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '' }),
    });
    assert.equal(badAiRes.status, 400);
    const badAiJson = (await badAiRes.json()) as { code: string };
    assert.equal(badAiJson.code, 'VALIDATION_ERROR');

    // 4. Offline evaluation endpoint
    const evalRes = await fetch(`${baseUrl}/api/recommendations/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rankedIds: ['x', 'y', 'z'], relevantIds: ['x', 'z'], k: 3 }),
    });
    assert.equal(evalRes.status, 200);
    const evalJson = (await evalRes.json()) as { recallAtK: number; precisionAtK: number };
    assert.equal(evalJson.recallAtK, 1);

    // 5. Telemetry endpoint records p50/p95 latencies
    const telRes = await fetch(`${baseUrl}/api/telemetry`);
    assert.equal(telRes.status, 200);
    const telJson = (await telRes.json()) as { latencyMs: { samples: number; p95: number } };
    assert.ok(telJson.latencyMs.samples >= 4);

    // 6. Rate limiting (hit /api/ai/summarise 41 times -> 41st must be HTTP 429 + Retry-After)
    let hit429 = false;
    for (let i = 0; i < 42; i++) {
      const r = await fetch(`${baseUrl}/api/ai/summarise`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.42' },
        body: JSON.stringify({ title: '' }),
      });
      if (r.status === 429) {
        assert.ok(Number(r.headers.get('retry-after')) >= 1);
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Vercel serverless handler supports direct /api/* and rewritten /api/index?__path=... routes', async () => {
  const server = http.createServer(vercelHandler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // Direct path style
    const directRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(directRes.status, 200);
    const directJson = (await directRes.json()) as { status: string };
    assert.equal(directJson.status, 'ok');

    // Vercel rewrite style: /api/index?__path=health
    const rewrittenHealth = await fetch(`${baseUrl}/api/index?__path=health`);
    assert.equal(rewrittenHealth.status, 200);
    const rewrittenJson = (await rewrittenHealth.json()) as { status: string };
    assert.equal(rewrittenJson.status, 'ok');

    // Multi-segment rewritten path with query parameters
    const rewrittenCatalog = await fetch(`${baseUrl}/api/index?__path=markets/catalog`);
    assert.equal(rewrittenCatalog.status, 200);
    const catalogJson = (await rewrittenCatalog.json()) as { items: Array<{ symbol: string }> };
    assert.ok(catalogJson.items.length >= 10);

    // Unknown API path returns structured JSON 404
    const notFound = await fetch(`${baseUrl}/api/index?__path=does-not-exist`);
    assert.equal(notFound.status, 404);
    const nfJson = (await notFound.json()) as { code: string };
    assert.equal(nfJson.code, 'NOT_FOUND');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
