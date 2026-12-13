import type { NextFunction, Request, Response } from 'express';
import { stateStore } from '../store/stateStore.ts';

const MAX_LATENCY_SAMPLES = 500;
const startedAt = Date.now();

interface RouteMetrics {
  latencies: number[];
  requests: number;
  errors: number;
}

const globalLatencies: number[] = [];
const routeMetrics = new Map<string, RouteMetrics>();

export const usageStats = {
  newsRequests: 0,
  newsCacheHits: 0,
  newsRefreshes: 0,
  aiRequests: 0,
  aiCacheHits: 0,
  aiErrors: 0,
  marketRequests: 0,
  marketCacheHits: 0,
  forecastRequests: 0,
  recommendationRequests: 0,
};

function hydratePersistedCounters(): void {
  const persisted = stateStore.getAllCounters();
  for (const key of Object.keys(usageStats) as Array<keyof typeof usageStats>) {
    if (typeof persisted[key] === 'number' && Number.isFinite(persisted[key])) {
      usageStats[key] = persisted[key];
    }
  }
}

hydratePersistedCounters();

export function recordUsageStat(key: keyof typeof usageStats, delta = 1): void {
  usageStats[key] += delta;
  stateStore.incrementCounter(key, delta);
}

function normalizeRouteGroup(reqPath: string): string {
  if (reqPath.startsWith('/api/news/')) return '/api/news/*';
  if (reqPath.startsWith('/api/ai/')) return reqPath;
  if (reqPath.startsWith('/api/markets/')) return '/api/markets/*';
  if (reqPath.startsWith('/api/forecast')) return '/api/forecast/*';
  if (reqPath.startsWith('/api/recommendations')) return '/api/recommendations/*';
  return reqPath;
}

function pushSample(arr: number[], value: number): void {
  arr.push(value);
  if (arr.length > MAX_LATENCY_SAMPLES) {
    arr.shift();
  }
}

export function percentile(samples: number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function mean(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sum = samples.reduce((acc, v) => acc + v, 0);
  return Number((sum / samples.length).toFixed(2));
}

export function telemetryMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.path.startsWith('/api/')) {
      next();
      return;
    }

    const start = performance.now();
    res.on('finish', () => {
      const durationMs = Math.max(0, Number((performance.now() - start).toFixed(2)));
      pushSample(globalLatencies, durationMs);

      const group = normalizeRouteGroup(req.path);
      const entry = routeMetrics.get(group) ?? { latencies: [], requests: 0, errors: 0 };
      entry.requests += 1;
      if (res.statusCode >= 400) {
        entry.errors += 1;
      }
      pushSample(entry.latencies, durationMs);
      routeMetrics.set(group, entry);
    });

    next();
  };
}

export interface TelemetrySnapshot {
  uptimeSec: number;
  latencyMs: {
    p50: number;
    p95: number;
    avg: number;
    max: number;
    samples: number;
  };
  cacheHitRatios: {
    ai: number;
    news: number;
    market: number;
  };
  routes: Record<
    string,
    {
      requests: number;
      errors: number;
      p50Ms: number;
      p95Ms: number;
    }
  >;
  usage: typeof usageStats;
}

export function getTelemetrySnapshot(): TelemetrySnapshot {
  const aiTotal = usageStats.aiRequests + usageStats.aiCacheHits;
  const aiRatio = aiTotal > 0 ? Number((usageStats.aiCacheHits / aiTotal).toFixed(4)) : 0;
  const newsRatio =
    usageStats.newsRequests > 0 ? Number((usageStats.newsCacheHits / usageStats.newsRequests).toFixed(4)) : 0;
  const marketRatio =
    usageStats.marketRequests > 0 ? Number((usageStats.marketCacheHits / usageStats.marketRequests).toFixed(4)) : 0;

  const routes: TelemetrySnapshot['routes'] = {};
  for (const [route, stats] of routeMetrics.entries()) {
    routes[route] = {
      requests: stats.requests,
      errors: stats.errors,
      p50Ms: percentile(stats.latencies, 50),
      p95Ms: percentile(stats.latencies, 95),
    };
  }

  return {
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    latencyMs: {
      p50: percentile(globalLatencies, 50),
      p95: percentile(globalLatencies, 95),
      avg: mean(globalLatencies),
      max: globalLatencies.length ? Number(Math.max(...globalLatencies).toFixed(2)) : 0,
      samples: globalLatencies.length,
    },
    cacheHitRatios: {
      ai: aiRatio,
      news: newsRatio,
      market: marketRatio,
    },
    routes,
    usage: { ...usageStats },
  };
}
