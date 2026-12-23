import { OutboxService } from './outbox.service';

describe('OutboxService drain', () => {
  const claimed = (n: number, attempts = 1) =>
    Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 't', channel: 'c', payload: { i }, attempts, maxAttempts: 5, failedAt: null }));

  it('hands each claimed batch to the deliverer in one call and marks it sent with one write', async () => {
    const events = claimed(23);
    const prisma = {
      // One claim returns the whole backlog (fewer than the batch size, so the drain stops).
      $queryRaw: jest.fn().mockReturnValueOnce(Promise.resolve(events)),
      outboxEvent: { update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 23 }) },
    };
    const calls: string[][] = [];
    const outbox = new OutboxService(prisma as never, async (batch) => {
      calls.push(batch.map((e) => e.id));
    });

    expect(await outbox.drain(50, 5_000)).toBe(23);
    expect(calls).toEqual([events.map((e) => e.id)]);
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: events.map((e) => e.id) } },
      data: { sentAt: expect.any(Date) },
    });
    expect(prisma.outboxEvent.update).not.toHaveBeenCalled();
  });

  it('a failed batch is not marked sent; each event gets its own retry time, the last attempt is given up', async () => {
    const events = [...claimed(2, 1), { ...claimed(1, 5)[0], id: 'last' }];
    const prisma = {
      $queryRaw: jest.fn().mockReturnValueOnce(Promise.resolve(events)),
      outboxEvent: { update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const outbox = new OutboxService(prisma as never, async () => {
      throw new Error('push provider down');
    });

    expect(await outbox.drain(50, 5_000)).toBe(0);
    // One write per retry time (events with the same attempt count share it), not one per event.
    expect(prisma.outboxEvent.update).not.toHaveBeenCalled();
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledTimes(2);
    const calls = prisma.outboxEvent.updateMany.mock.calls.map(([a]: any) => a);
    expect(calls.some((a: any) => a.data.sentAt)).toBe(false);
    const retry = calls.find((a: any) => a.data.nextAttemptAt);
    const giveUp = calls.find((a: any) => a.data.failedAt);
    expect(retry).toMatchObject({ where: { id: { in: ['e0', 'e1'] } }, data: { lastError: 'push provider down' } });
    expect(giveUp).toMatchObject({ where: { id: { in: ['last'] } }, data: { lastError: 'push provider down' } });
  });
});
