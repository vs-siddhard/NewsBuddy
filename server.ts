import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApiApp } from './server/app.ts';
import { getEnvSummary } from './server/middleware/security.ts';
import { stateStore } from './server/store/stateStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliOption(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

const isProd = process.env.NODE_ENV === 'production';
const cliPort = Number(parseCliOption('--port') ?? parseCliOption('-p'));
const HOST = parseCliOption('--host') || '0.0.0.0';
const PORT =
  Number.isInteger(cliPort) && cliPort > 0 && cliPort <= 65535
    ? cliPort
    : isProd
      ? Number(process.env.PORT) || 3000
      : 3000;

async function startServer() {
  const app = createApiApp();

  // Frontend serving (Vite dev middleware in development, static dist in production)
  let viteServer: { middlewares: express.RequestHandler; close: () => Promise<void> } | null = null;

  if (!isProd) {
    // Serve a zero-WebSocket /@vite/client stub in dev mode (hmr/ws are disabled in this environment).
    // Preserves Vite's updateStyle/removeStyle/createHotContext exports for CSS modules without opening a WebSocket.
    const NOOP_VITE_CLIENT_ESM = [
      'const sheetsMap = new Map();',
      'export function updateStyle(id, content) {',
      '  let style = sheetsMap.get(id);',
      '  if (!style) {',
      '    style = document.createElement("style");',
      '    style.setAttribute("type", "text/css");',
      '    style.setAttribute("data-vite-dev-id", id);',
      '    style.textContent = content;',
      '    document.head.appendChild(style);',
      '    sheetsMap.set(id, style);',
      '  } else {',
      '    style.textContent = content;',
      '  }',
      '}',
      'export function removeStyle(id) {',
      '  const style = sheetsMap.get(id);',
      '  if (style) {',
      '    style.remove();',
      '    sheetsMap.delete(id);',
      '  }',
      '}',
      'export function createHotContext() {',
      '  return {',
      '    data: {},',
      '    accept() {},',
      '    acceptExports() {},',
      '    dispose() {},',
      '    prune() {},',
      '    decline() {},',
      '    invalidate() {},',
      '    on() {},',
      '    off() {},',
      '    send() {},',
      '  };',
      '}',
      'export function injectQuery(url, queryToInject) {',
      '  if (!url.startsWith(".") && !url.startsWith("/")) return url;',
      '  const pathname = url.replace(/[?#].*$/s, "");',
      '  const { search, hash } = new URL(url, "http://vite.dev");',
      '  return pathname + "?" + queryToInject + (search ? "&" + search.slice(1) : "") + (hash || "");',
      '}',
      'export class ErrorOverlay extends HTMLElement {}',
    ].join('\n');

    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(NOOP_VITE_CLIENT_ESM);
    });

    const viteReady = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: 'spa',
      })
    );

    viteReady
      .then((vite) => {
        viteServer = vite;
      })
      .catch((err) => {
        console.error(
          '[NewsBuddy] Vite middleware failed to initialize:',
          err instanceof Error ? err.message : 'Unknown error'
        );
        process.exit(1);
      });

    app.use((req, res, next) => {
      if (viteServer) {
        viteServer.middlewares(req, res, next);
        return;
      }
      viteReady
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next);
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, HOST, () => {
    const env = getEnvSummary();
    const store = stateStore.getInfo();
    console.log(
      `[NewsBuddy] Server running on http://${HOST}:${PORT} (mode=${isProd ? 'production' : 'development'}, store=${store.engine}:${store.mode}, aiConfigured=${env.geminiConfigured})`
    );
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[NewsBuddy] Received ${signal}, shutting down cleanly...`);
    const finish = () => {
      stateStore.close();
      httpServer.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    };
    if (viteServer) {
      viteServer.close().catch(() => undefined).finally(finish);
    } else {
      finish();
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('[NewsBuddy] Fatal startup error:', err instanceof Error ? err.message : 'Unknown error');
  process.exit(1);
});
