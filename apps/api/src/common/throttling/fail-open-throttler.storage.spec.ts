import { FailOpenThrottlerStorage } from './fail-open-throttler.storage';

describe('FailOpenThrottlerStorage', () => {
  const record = { totalHits: 7, timeToExpire: 30, isBlocked: false, timeToBlockExpire: 0 };

  it('uses the shared Redis counter when it works', async () => {
    const primary = { increment: jest.fn().mockResolvedValue(record) };
    const storage = new FailOpenThrottlerStorage(primary);
    await expect(storage.increment('k', 60_000, 100, 0, 'default')).resolves.toEqual(record);
    storage.onApplicationShutdown();
  });

  it('keeps counting (and blocking) in memory when Redis fails', async () => {
    const primary = { increment: jest.fn().mockRejectedValue(new Error('Stream isn\'t writeable')) };
    const storage = new FailOpenThrottlerStorage(primary);
    jest.spyOn((storage as any).logger, 'warn').mockImplementation(() => undefined);
    let last;
    for (let i = 0; i < 3; i++) last = await storage.increment('ip:1.2.3.4', 60_000, 2, 60_000, 'default');
    expect(last).toMatchObject({ totalHits: 3, isBlocked: true });
    storage.onApplicationShutdown();
  });
});
