import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export interface StoreInfo {
  engine: 'sqlite' | 'memory';
  persistent: boolean;
  mode: 'file' | 'memory';
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  resetAt: number;
  retryAfterSec: number;
}

interface SqliteStatementLike {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

type DatabaseSyncConstructor = new (location: string) => SqliteDatabaseLike;

function loadSqliteConstructor(): DatabaseSyncConstructor | null {
  try {
    const req = createRequire(import.meta.url);
    const builtinName = 'node:' + 'sqlite';
    const mod = req(builtinName) as { DatabaseSync?: DatabaseSyncConstructor };
    return typeof mod?.DatabaseSync === 'function' ? mod.DatabaseSync : null;
  } catch {
    return null;
  }
}

class DurableStateStore {
  private db: SqliteDatabaseLike | null = null;
  private persistent = false;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  // Fallback in-memory maps used only when node:sqlite is unavailable (e.g., Node 20 serverless)
  private memKv = new Map<string, { payload: string; expiresAt: number; updatedAt: number }>();
  private memRates = new Map<string, { count: number; resetAt: number }>();
  private memCounters = new Map<string, number>();

  constructor() {
    this.db = this.openDatabase();
    if (this.db) {
      this.initSchema();
    }
    this.cleanupExpired();
    this.cleanupTimer = setInterval(() => this.cleanupExpired(), 5 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  private openDatabase(): SqliteDatabaseLike | null {
    const DatabaseSyncCtor = loadSqliteConstructor();
    if (!DatabaseSyncCtor) {
      this.persistent = false;
      return null;
    }

    const configured = process.env.NEWSBUDDY_DB_PATH?.trim();
    if (configured === ':memory:' || process.env.NODE_ENV === 'test') {
      this.persistent = false;
      return new DatabaseSyncCtor(':memory:');
    }

    const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
    const candidates = isServerless
      ? [configured ? path.resolve(configured) : path.join('/tmp', 'newsbuddy.sqlite')]
      : [
          configured ? path.resolve(configured) : path.resolve(process.cwd(), 'data', 'newsbuddy.sqlite'),
          path.join('/tmp', 'newsbuddy.sqlite'),
        ];

    for (const candidate of candidates) {
      try {
        const dir = path.dirname(candidate);
        fs.mkdirSync(dir, { recursive: true });
        const db = new DatabaseSyncCtor(candidate);
        db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;');
        this.persistent = true;
        return db;
      } catch {
        // Try next candidate or fall back to in-memory SQLite
      }
    }

    try {
      this.persistent = false;
      return new DatabaseSyncCtor(':memory:');
    } catch {
      this.persistent = false;
      return null;
    }
  }

  private initSchema(): void {
    if (!this.db) return;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv_cache (
        namespace TEXT NOT NULL,
        cache_key TEXT NOT NULL,
        payload TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, cache_key)
      );

      CREATE INDEX IF NOT EXISTS idx_kv_cache_expires ON kv_cache(expires_at);

      CREATE TABLE IF NOT EXISTS rate_limits (
        bucket_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits(reset_at);

      CREATE TABLE IF NOT EXISTS telemetry_counters (
        counter_key TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
    `);
  }

  getInfo(): StoreInfo {
    if (!this.db) {
      return {
        engine: 'memory',
        persistent: false,
        mode: 'memory',
      };
    }
    return {
      engine: 'sqlite',
      persistent: this.persistent,
      mode: this.persistent ? 'file' : 'memory',
    };
  }

  getJson<T>(namespace: string, key: string): T | null {
    if (!this.db) {
      const composite = `${namespace}:${key}`;
      const row = this.memKv.get(composite);
      if (!row) return null;
      if (Date.now() > row.expiresAt) {
        this.memKv.delete(composite);
        return null;
      }
      try {
        return JSON.parse(row.payload) as T;
      } catch {
        return null;
      }
    }

    try {
      const stmt = this.db.prepare(
        'SELECT payload, expires_at FROM kv_cache WHERE namespace = ? AND cache_key = ?'
      );
      const row = stmt.get(namespace, key) as { payload: string; expires_at: number } | undefined;
      if (!row) return null;

      if (Date.now() > row.expires_at) {
        this.deleteKey(namespace, key);
        return null;
      }

      return JSON.parse(row.payload) as T;
    } catch {
      return null;
    }
  }

  getJsonAllowStale<T>(namespace: string, key: string): { value: T; expired: boolean } | null {
    if (!this.db) {
      const row = this.memKv.get(`${namespace}:${key}`);
      if (!row) return null;
      try {
        return {
          value: JSON.parse(row.payload) as T,
          expired: Date.now() > row.expiresAt,
        };
      } catch {
        return null;
      }
    }

    try {
      const stmt = this.db.prepare(
        'SELECT payload, expires_at FROM kv_cache WHERE namespace = ? AND cache_key = ?'
      );
      const row = stmt.get(namespace, key) as { payload: string; expires_at: number } | undefined;
      if (!row) return null;

      return {
        value: JSON.parse(row.payload) as T,
        expired: Date.now() > row.expires_at,
      };
    } catch {
      return null;
    }
  }

  setJson(namespace: string, key: string, value: unknown, ttlMs: number, maxNamespaceEntries = 500): void {
    const now = Date.now();
    const expiresAt = now + Math.max(1000, ttlMs);

    if (!this.db) {
      try {
        const prefix = `${namespace}:`;
        this.memKv.set(`${prefix}${key}`, {
          payload: JSON.stringify(value),
          expiresAt,
          updatedAt: now,
        });

        const matching: Array<[string, number]> = [];
        for (const [k, v] of this.memKv.entries()) {
          if (k.startsWith(prefix)) matching.push([k, v.updatedAt]);
        }
        if (matching.length > maxNamespaceEntries) {
          matching.sort((a, b) => a[1] - b[1]);
          const excess = matching.length - maxNamespaceEntries;
          for (let i = 0; i < excess; i++) {
            this.memKv.delete(matching[i][0]);
          }
        }
      } catch {
        // Non-fatal
      }
      return;
    }

    try {
      const serialized = JSON.stringify(value);
      const upsert = this.db.prepare(`
        INSERT INTO kv_cache (namespace, cache_key, payload, expires_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(namespace, cache_key) DO UPDATE SET
          payload = excluded.payload,
          expires_at = excluded.expires_at,
          updated_at = excluded.updated_at
      `);
      upsert.run(namespace, key, serialized, expiresAt, now);

      const countStmt = this.db.prepare('SELECT COUNT(*) as total FROM kv_cache WHERE namespace = ?');
      const countRow = countStmt.get(namespace) as { total: number } | undefined;
      if (countRow && countRow.total > maxNamespaceEntries) {
        const excess = countRow.total - maxNamespaceEntries;
        const pruneStmt = this.db.prepare(`
          DELETE FROM kv_cache
          WHERE namespace = ? AND cache_key IN (
            SELECT cache_key FROM kv_cache WHERE namespace = ? ORDER BY updated_at ASC LIMIT ?
          )
        `);
        pruneStmt.run(namespace, namespace, excess);
      }
    } catch {
      // Non-fatal persistence failure; callers continue cleanly
    }
  }

  deleteKey(namespace: string, key: string): void {
    if (!this.db) {
      this.memKv.delete(`${namespace}:${key}`);
      return;
    }
    try {
      const stmt = this.db.prepare('DELETE FROM kv_cache WHERE namespace = ? AND cache_key = ?');
      stmt.run(namespace, key);
    } catch {
      // Ignore cleanup errors
    }
  }

  consumeRateLimit(bucketKey: string, maxRequests: number, windowMs: number, now = Date.now()): RateLimitResult {
    if (!this.db) {
      const row = this.memRates.get(bucketKey);
      if (!row || now >= row.resetAt) {
        const resetAt = now + windowMs;
        this.memRates.set(bucketKey, { count: 1, resetAt });
        return {
          allowed: true,
          count: 1,
          limit: maxRequests,
          resetAt,
          retryAfterSec: 0,
        };
      }
      if (row.count >= maxRequests) {
        return {
          allowed: false,
          count: row.count,
          limit: maxRequests,
          resetAt: row.resetAt,
          retryAfterSec: Math.max(1, Math.ceil((row.resetAt - now) / 1000)),
        };
      }
      row.count += 1;
      return {
        allowed: true,
        count: row.count,
        limit: maxRequests,
        resetAt: row.resetAt,
        retryAfterSec: 0,
      };
    }

    const selectStmt = this.db.prepare('SELECT count, reset_at FROM rate_limits WHERE bucket_key = ?');
    const row = selectStmt.get(bucketKey) as { count: number; reset_at: number } | undefined;

    if (!row || now >= row.reset_at) {
      const resetAt = now + windowMs;
      const upsert = this.db.prepare(`
        INSERT INTO rate_limits (bucket_key, count, reset_at)
        VALUES (?, 1, ?)
        ON CONFLICT(bucket_key) DO UPDATE SET count = 1, reset_at = excluded.reset_at
      `);
      upsert.run(bucketKey, resetAt);
      return {
        allowed: true,
        count: 1,
        limit: maxRequests,
        resetAt,
        retryAfterSec: 0,
      };
    }

    if (row.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((row.reset_at - now) / 1000));
      return {
        allowed: false,
        count: row.count,
        limit: maxRequests,
        resetAt: row.reset_at,
        retryAfterSec,
      };
    }

    const nextCount = row.count + 1;
    const updateStmt = this.db.prepare('UPDATE rate_limits SET count = ? WHERE bucket_key = ?');
    updateStmt.run(nextCount, bucketKey);

    return {
      allowed: true,
      count: nextCount,
      limit: maxRequests,
      resetAt: row.reset_at,
      retryAfterSec: 0,
    };
  }

  resetRateLimits(): void {
    if (!this.db) {
      this.memRates.clear();
      return;
    }
    try {
      this.db.exec('DELETE FROM rate_limits');
    } catch {
      // Ignore
    }
  }

  incrementCounter(key: string, delta = 1): number {
    if (!this.db) {
      const next = (this.memCounters.get(key) ?? 0) + delta;
      this.memCounters.set(key, next);
      return next;
    }
    try {
      const upsert = this.db.prepare(`
        INSERT INTO telemetry_counters (counter_key, value)
        VALUES (?, ?)
        ON CONFLICT(counter_key) DO UPDATE SET value = value + excluded.value
      `);
      upsert.run(key, delta);
      const getStmt = this.db.prepare('SELECT value FROM telemetry_counters WHERE counter_key = ?');
      const row = getStmt.get(key) as { value: number } | undefined;
      return row?.value ?? delta;
    } catch {
      return 0;
    }
  }

  getAllCounters(): Record<string, number> {
    if (!this.db) {
      return Object.fromEntries(this.memCounters.entries());
    }
    try {
      const stmt = this.db.prepare('SELECT counter_key, value FROM telemetry_counters');
      const rows = stmt.all() as Array<{ counter_key: string; value: number }>;
      const out: Record<string, number> = {};
      for (const row of rows) {
        out[row.counter_key] = row.value;
      }
      return out;
    } catch {
      return {};
    }
  }

  cleanupExpired(now = Date.now()): void {
    if (!this.db) {
      for (const [k, v] of this.memKv.entries()) {
        if (v.expiresAt < now - 60 * 60 * 1000) this.memKv.delete(k);
      }
      for (const [k, v] of this.memRates.entries()) {
        if (v.resetAt < now) this.memRates.delete(k);
      }
      return;
    }
    try {
      this.db.prepare('DELETE FROM kv_cache WHERE expires_at < ?').run(now - 60 * 60 * 1000);
      this.db.prepare('DELETE FROM rate_limits WHERE reset_at < ?').run(now);
    } catch {
      // Ignore periodic cleanup errors
    }
  }

  close(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (!this.db) return;
    try {
      this.db.close();
    } catch {
      // Already closed
    }
  }
}

export const stateStore = new DurableStateStore();
