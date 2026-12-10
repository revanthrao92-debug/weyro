import { Logger, OnApplicationShutdown } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';

const WARN_EVERY_MS = 60_000;

/**
 * H3: rate-limit counters live in Redis so every API task shares them. If Redis is down or slow,
 * counting falls back to this task's memory instead of failing the request: limits keep working
 * (per task) and a Redis blip can no longer turn every request, including /health, into a 500.
 */
export class FailOpenThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly logger = new Logger('ThrottlerStorage');
  private readonly memory = new ThrottlerStorageService();
  private lastWarnAt = 0;

  constructor(private readonly primary: ThrottlerStorage & { onModuleDestroy?: () => void }) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<ThrottlerStorageRecord> {
    try {
      return await this.primary.increment(key, ttl, limit, blockDuration, throttlerName);
    } catch (err: any) {
      if (Date.now() - this.lastWarnAt > WARN_EVERY_MS) {
        this.lastWarnAt = Date.now();
        this.logger.warn(`Redis rate-limit store unavailable, counting in memory: ${err?.message ?? err}`);
      }
      return this.memory.increment(key, ttl, limit, blockDuration, throttlerName);
    }
  }

  onApplicationShutdown(): void {
    this.primary.onModuleDestroy?.();
    this.memory.onApplicationShutdown();
  }
}
