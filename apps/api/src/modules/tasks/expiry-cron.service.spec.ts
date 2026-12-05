import { ExpiryCronService } from './expiry-cron.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdvisoryLockService } from '../../prisma/advisory-lock.service';
import { env } from '../../config/env.config';

describe('ExpiryCronService', () => {
  const build = (locked: boolean) => {
    const prisma = {
      serviceRequest: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      quotation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      driverBooking: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      outboxEvent: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(),
      $executeRaw: jest.fn().mockResolvedValue(0),
    };
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const lock = {
      tryLock: jest.fn().mockResolvedValue(locked),
      release: jest.fn().mockResolvedValue(undefined),
    };
    const service = new ExpiryCronService(
      prisma as unknown as PrismaService,
      lock as unknown as AdvisoryLockService,
    );
    return { service, prisma, lock };
  };

  it('skips the run when another replica holds the lock', async () => {
    const { service, prisma, lock } = build(false);
    await service.handleExpiration();
    expect(prisma.serviceRequest.updateMany).not.toHaveBeenCalled();
    expect(lock.release).not.toHaveBeenCalled();
  });

  it('runs and releases the lock when it gets it', async () => {
    const { service, prisma, lock } = build(true);
    await service.handleExpiration();
    expect(prisma.serviceRequest.updateMany).toHaveBeenCalled();
    expect(prisma.quotation.updateMany).toHaveBeenCalled();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1); // expired idempotency keys pruned
    expect(lock.release).toHaveBeenCalledWith('expiry');
  });

  it('releases the lock even when the update fails', async () => {
    const { service, prisma, lock } = build(true);
    prisma.serviceRequest.updateMany.mockRejectedValue(new Error('db down'));
    await service.handleExpiration();
    expect(lock.release).toHaveBeenCalledWith('expiry');
  });

  it('expires driver trips nobody accepted before the start time, and tells the customer once', async () => {
    const { service, prisma } = build(true);
    prisma.driverBooking.findMany.mockResolvedValue([
      { id: 't1', ref: 'T-1', customer: { userId: 'u1' } },
      { id: 't2', ref: 'T-2', customer: { userId: 'u2' } },
    ]);
    // t2 was accepted by its driver in the meantime: compare-and-set finds nothing to move.
    prisma.driverBooking.updateMany.mockImplementation(async ({ where }: any) => ({ count: where.id === 't1' ? 1 : 0 }));

    await service.handleExpiration();

    expect(prisma.driverBooking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: 'REQUESTED', startAt: { lt: expect.any(Date) } }) }),
    );
    expect(prisma.driverBooking.updateMany).toHaveBeenCalledWith({ where: { id: 't1', status: 'REQUESTED' }, data: { status: 'EXPIRED' } });
    expect(prisma.outboxEvent.create).toHaveBeenCalledTimes(1);
    expect(prisma.outboxEvent.create.mock.calls[0][0].data.payload).toMatchObject({ userId: 'u1', title: 'No driver accepted your trip' });
  });

  it('leaves Driver Go trips alone (no notifications) while the feature is switched off', async () => {
    const flag = env as { FEATURE_DRIVER_GO: boolean };
    flag.FEATURE_DRIVER_GO = false;
    try {
      const { service, prisma, lock } = build(true);
      await service.handleExpiration();
      expect(prisma.driverBooking.findMany).not.toHaveBeenCalled();
      expect(prisma.outboxEvent.create).not.toHaveBeenCalled();
      expect(prisma.serviceRequest.updateMany).toHaveBeenCalled(); // the rest still runs
      expect(lock.release).toHaveBeenCalledWith('expiry');
    } finally {
      flag.FEATURE_DRIVER_GO = true;
    }
  });
});
