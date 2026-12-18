import { DRAIN_CONCURRENCY, OutboxService } from './outbox.service';

describe('OutboxService drain', () => {
  it(`delivers a batch at most ${DRAIN_CONCURRENCY} at a time, and every event once`, async () => {
    const events = Array.from({ length: 23 }, (_, i) => ({
      id: `e${i}`, type: 't', channel: 'c', payload: {}, attempts: 1, maxAttempts: 5, failedAt: null,
    }));
    const prisma = {
      // One claim returns the whole backlog (fewer than the batch size, so the drain stops).
      $queryRaw: jest.fn().mockReturnValueOnce(Promise.resolve(events)),
      outboxEvent: { update: jest.fn().mockResolvedValue({}) },
    };
    let inFlight = 0;
    let peak = 0;
    const seen: string[] = [];
    const outbox = new OutboxService(prisma as never, async (event) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      seen.push(event.id);
      inFlight -= 1;
    });

    expect(await outbox.drain(50, 5_000)).toBe(23);
    expect(peak).toBe(DRAIN_CONCURRENCY);
    expect(seen.sort()).toEqual(events.map((e) => e.id).sort());
    expect(prisma.outboxEvent.update).toHaveBeenCalledTimes(23); // each marked sent once
  });
});
