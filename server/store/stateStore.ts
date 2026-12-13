import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface StoreInfo {
  engine: 'sqlite';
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

class DurableStateStore {
  private db: DatabaseSync;
  private persistent = false;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.db = this.openDatabase();
    this.initSchema();
    this.cleanupExpired();
    this.cleanupTimer = setInterval(() => this.cleanupExpired(), 5 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  private openDatabase(): DatabaseSync {
    const configured = process.env.NEWSBUDDY_DB_PATH?.trim();
    if (configured === ':memory:' || process.env.NODE_ENV === 'test') {
      this.persistent = false;
      return new DatabaseSync(':memory:');
    }

    const candidates = [
      configured ? path.resolve(configured) : path.resolve(process.cwd(), 'data', 'newsbuddy.sqlite'),
      path.join('/tmp', 'newsbuddy.sqlite'),
    ];

    for (const candidate of candidates) {
      try {
        const dir = path.dirname(candidate);
        fs.mkdirSync(dir, { recursive: true });
        const db = new DatabaseSync(candidate);
        db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;');
        this.persistent = true;
        return db;
      } catch {
        // Try next candidate or fall back to in-memory SQLite
      }
    }

    this.persistent = false;
    return new DatabaseSync(':memory:');
  }

  private initSchema(): void {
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
    return {
      engine: 'sqlite',
      persistent: this.persistent,
      mode: this.persistent ? 'file' : 'memory',
    };
  }

  getJson<T>(namespace: string, key: string): T | null {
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
    try {
      const now = Date.now();
      const expiresAt = now + Math.max(1000, ttlMs);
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
    try {
      const stmt = this.db.prepare('DELETE FROM kv_cache WHERE namespace = ? AND cache_key = ?');
      stmt.run(namespace, key);
    } catch {
      // Ignore cleanup errors
    }
  }

  consumeRateLimit(bucketKey: string, maxRequests: number, windowMs: number, now = Date.now()): RateLimitResult {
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
    try {
      this.db.exec('DELETE FROM rate_limits');
    } catch {
      // Ignore
    }
  }

  incrementCounter(key: string, delta = 1): number {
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
    try {
      this.db.close();
    } catch {
      // Already closed
    }
  }
}

export const stateStore = new DurableStateStore();
