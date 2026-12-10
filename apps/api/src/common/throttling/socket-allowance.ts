import type { ThrottlerStorage } from '@nestjs/throttler';

/**
 * M11: socket events limited per USER (not per connection, which a reconnect resets), in the same
 * storage as the HTTP throttler (Redis shared by every task, memory if Redis is down).
 * No storage (unit tests building a gateway by hand) means no limit.
 */
export async function socketAllowed(
  storage: ThrottlerStorage | undefined,
  key: string,
  limitPerMinute: number,
): Promise<boolean> {
  return withinLimit(storage, `socket:${key}`, limitPerMinute, 60_000);
}

/** A counter in the throttler storage: true while `key` has been used at most `limit` times in the window. */
export async function withinLimit(
  storage: ThrottlerStorage | undefined,
  key: string,
  limit: number,
  windowMs: number,
): Promise<boolean> {
  if (!storage) return true;
  const record = await storage.increment(key, windowMs, limit, 0, 'custom');
  return record.totalHits <= limit;
}
