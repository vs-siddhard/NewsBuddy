import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { ZodType } from 'zod';
import { stateStore } from '../store/stateStore.ts';
import { usageStats } from './telemetry.ts';

export { usageStats };

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}

export function resolveClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === 'string'
      ? forwarded.split(',')[0]
      : req.ip || 'unknown';
  return rawIp.trim() || 'unknown';
}

export function createRateLimiter(options: RateLimitOptions) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = resolveClientIp(req);
    const key = `${options.keyPrefix}:${ip}`;
    const result = stateStore.consumeRateLimit(key, options.maxRequests, options.windowMs);

    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, result.limit - result.count)));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
        code: 'RATE_LIMITED',
        retryAfterSec: result.retryAfterSec,
      });
      return;
    }

    next();
  };
}

export function requestIdMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
    const safeId = /^[a-zA-Z0-9._-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    res.setHeader('X-Request-Id', safeId);
    next();
  };
}

export function securityHeadersMiddleware() {
  return (_req: Request, res: Response, next: NextFunction): void => {
    // Iframe-compatible hardening headers (never set X-Frame-Options: DENY)
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    next();
  };
}

export function validateBody<T>(schema: ZodType<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid request payload.',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.slice(0, 5).map((issue) => ({
          path: issue.path.join('.') || 'body',
          message: issue.message,
        })),
      });
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\0/g, '').trim().slice(0, maxLen);
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidStockSymbol(symbol: unknown): symbol is string {
  if (typeof symbol !== 'string') return false;
  return /^[A-Z0-9.\-^]{1,20}$/.test(symbol.trim().toUpperCase());
}

export function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export interface EnvValidationSummary {
  geminiConfigured: boolean;
  gnewsConfigured: boolean;
  newsApiConfigured: boolean;
  marketProviderConfigured: boolean;
  marketProvider: string;
  redisConfigured: boolean;
  forecastMicroserviceConfigured: boolean;
}

export function isNonPlaceholderKey(value: string | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('MY_') || trimmed.startsWith('YOUR_') || trimmed.toLowerCase() === 'placeholder') {
    return false;
  }
  return true;
}

export function getEnvSummary(): EnvValidationSummary {
  const redisUrl = process.env.REDIS_URL?.trim() || '';
  return {
    geminiConfigured: isNonPlaceholderKey(process.env.GEMINI_API_KEY),
    gnewsConfigured: isNonPlaceholderKey(process.env.GNEWS_API_KEY),
    newsApiConfigured: isNonPlaceholderKey(process.env.NEWS_API_KEY),
    marketProviderConfigured: isNonPlaceholderKey(process.env.MARKET_DATA_API_KEY),
    marketProvider: cleanString(process.env.MARKET_DATA_PROVIDER || 'twelvedata', 32) || 'twelvedata',
    redisConfigured: redisUrl.startsWith('redis://') || redisUrl.startsWith('rediss://') || isSafeHttpUrl(redisUrl),
    forecastMicroserviceConfigured: isSafeHttpUrl(process.env.FORECAST_SERVICE_URL),
  };
}
