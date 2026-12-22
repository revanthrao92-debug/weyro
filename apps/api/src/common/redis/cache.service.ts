import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from './redis.constants';

/**
 * CacheService — typed Redis cache with JSON serialisation + TTL.
 * Every operation catches Redis errors and falls back to the default
 * (Postgres remains the source of truth — Redis outage never blocks the API).
 *
 * Only touches the client when it is `ready`. Without REDIS_URL the injected
 * client is lazy, and any command would make it dial 127.0.0.1:6379 and retry
 * forever (log spam in production, a socket that keeps the process alive).
 */

export const CACHE_PREFIX = 'weyro:cache:';

@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  constructor(
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis | null,
  ) {}

  /** GET a cached value (parsed). Returns null on miss / Redis down. */
  async get<T>(key: string): Promise<T | null> {
    if (this.redis?.status !== 'ready') return null;
    try {
      const raw = await this.redis.get(CACHE_PREFIX + key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch (err: any) {
      this.logger.warn(`Cache GET failed for "${key}": ${err?.message}`);
      return null;
    }
  }

  /** SET a value with TTL seconds. Swallows errors (best-effort). */
  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (this.redis?.status !== 'ready') return;
    try {
      await this.redis.set(CACHE_PREFIX + key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err: any) {
      this.logger.warn(`Cache SET failed for "${key}": ${err?.message}`);
    }
  }

  /** DELETE one or more keys (cache invalidation after mutations). */
  async del(...keys: string[]): Promise<void> {
    if (this.redis?.status !== 'ready' || keys.length === 0) return;
    try {
      await this.redis.del(...keys.map((k) => CACHE_PREFIX + k));
    } catch (err: any) {
      this.logger.warn(`Cache DEL failed: ${err?.message}`);
    }
  }

  /** Invalidate all keys matching a pattern (e.g. "providers:*"). */
  async delPattern(pattern: string): Promise<void> {
    if (this.redis?.status !== 'ready') return;
    try {
      // SCAN in steps, never KEYS: KEYS walks the whole keyspace in one go and blocks Redis for everyone.
      let cursor = '0';
      do {
        const [next, keys] = await this.redis.scan(cursor, 'MATCH', CACHE_PREFIX + pattern, 'COUNT', 500);
        cursor = next;
        if (keys.length > 0) await this.redis.del(...keys);
      } while (cursor !== '0');
    } catch (err: any) {
      this.logger.warn(`Cache DEL_PATTERN failed for "${pattern}": ${err?.message}`);
    }
  }

  /**
   * Get-or-set pattern: checks the cache first, falls back to the
   * loader (DB query), stores the result with TTL.
   */
  async getOrSet<T>(key: string, ttlSeconds: number, loader: () => Promise<T>): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== null) {
      return cached;
    }
    const fresh = await loader();
    await this.set(key, fresh, ttlSeconds);
    return fresh;
  }

  /** Health probe. */
  async ping(): Promise<boolean> {
    if (this.redis?.status !== 'ready') return false;
    try {
      const res = await this.redis.ping();
      return res === 'PONG';
    } catch {
      return false;
    }
  }
}
