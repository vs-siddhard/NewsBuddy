import type { IncomingMessage, ServerResponse } from 'node:http';
import 'dotenv/config';
import { createApiApp } from './app.ts';

const app = createApiApp();

/**
 * Vercel Serverless Function entry point.
 * Handles both direct /api/* requests and vercel.json rewrites to /api/index?__path=...
 */
export default function handler(req: IncomingMessage, res: ServerResponse): void {
  const rawUrl = req.url || '/';

  if (rawUrl.startsWith('/api/index') || rawUrl === '/api' || rawUrl.startsWith('/api?')) {
    const parsed = new URL(rawUrl, 'http://localhost');
    const forwardedPath = parsed.searchParams.get('__path');
    if (forwardedPath !== null) {
      parsed.searchParams.delete('__path');
      const normalizedSegments = forwardedPath
        .replace(/^\/+/, '')
        .split('/')
        .filter((seg) => seg.length > 0)
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const qs = parsed.searchParams.toString();
      req.url = `/api/${normalizedSegments}${qs ? `?${qs}` : ''}`;
    }
  }

  app(req as never, res as never);
}
