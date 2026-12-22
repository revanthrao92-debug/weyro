import { CACHE_PREFIX, CacheService } from './cache.service';

describe('CacheService.delPattern', () => {
  it('walks matching keys with SCAN, never KEYS (KEYS blocks Redis for every client)', async () => {
    const redis: any = {
      status: 'ready',
      keys: jest.fn(),
      // Two pages: Redis returns cursor "0" when the walk is done.
      scan: jest
        .fn()
        .mockResolvedValueOnce(['7', [`${CACHE_PREFIX}providers:1`, `${CACHE_PREFIX}providers:2`]])
        .mockResolvedValueOnce(['0', [`${CACHE_PREFIX}providers:3`]]),
      del: jest.fn().mockResolvedValue(1),
    };
    await new CacheService(redis).delPattern('providers:*');

    expect(redis.keys).not.toHaveBeenCalled();
    expect(redis.scan).toHaveBeenNthCalledWith(1, '0', 'MATCH', `${CACHE_PREFIX}providers:*`, 'COUNT', 500);
    expect(redis.scan).toHaveBeenNthCalledWith(2, '7', 'MATCH', `${CACHE_PREFIX}providers:*`, 'COUNT', 500);
    expect(redis.del.mock.calls).toEqual([
      [`${CACHE_PREFIX}providers:1`, `${CACHE_PREFIX}providers:2`],
      [`${CACHE_PREFIX}providers:3`],
    ]);
  });

  it('skips empty pages and does nothing when Redis is not ready', async () => {
    const redis: any = { status: 'ready', scan: jest.fn().mockResolvedValueOnce(['0', []]), del: jest.fn() };
    await new CacheService(redis).delPattern('x:*');
    expect(redis.del).not.toHaveBeenCalled();

    const down: any = { status: 'connecting', scan: jest.fn(), del: jest.fn() };
    await new CacheService(down).delPattern('x:*');
    expect(down.scan).not.toHaveBeenCalled();
  });
});
