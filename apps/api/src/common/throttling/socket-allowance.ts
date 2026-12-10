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
  if (!storage) return true;
  const record = await storage.increment(`socket:${key}`, 60_000, limitPerMinute, 0, 'socket');
  return record.totalHits <= limitPerMinute;
}
