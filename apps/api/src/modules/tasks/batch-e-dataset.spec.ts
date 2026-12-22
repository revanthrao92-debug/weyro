import { DatasetService } from './dataset.service';
import { TRAINING_TEXT_CLEANER_VERSION } from '@weyro/api-contracts';

/** Audit #19: a review removed by moderation leaves the training dataset (events + day files). */
describe('DatasetService.captureText removed reviews (audit #19)', () => {
  const day = new Date('2026-12-01T10:00:00Z');

  it('treats a removed review as cleared text: its stored copy and day file go, nothing new is recorded', async () => {
    const prisma: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      event: {
        findFirst: jest.fn().mockResolvedValue({ id: 'e0' }),
        findMany: jest.fn(async ({ where }: any) =>
          where.entityType === 'Review'
            ? [{ id: 'rev-e1', entityRef: 'B-1', occurredAt: day, data: { field: 'review', text: 'Rude staff', v: TRAINING_TEXT_CLEANER_VERSION } }]
            : [],
        ),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      serviceRequest: { findMany: jest.fn().mockResolvedValue([]) },
      quotation: { findMany: jest.fn().mockResolvedValue([]) },
      booking: { findMany: jest.fn().mockResolvedValue([]) },
      // An older removed row whose comment was never blanked.
      review: {
        findMany: jest.fn().mockResolvedValue([
          { comment: 'Rude staff', rating: 1, status: 'REMOVED', booking: { ref: 'B-1' }, customer: { firstName: 'Asha', lastName: 'B' }, provider: { businessName: 'X' } },
        ]),
      },
      driverBooking: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (ops: any) => Promise.all(ops)),
    };
    const storage = { deletePrivateObject: jest.fn().mockResolvedValue(undefined) };
    const service = new DatasetService(prisma, { tryLock: jest.fn(), release: jest.fn() } as any, storage as any);

    await service.captureText(new Date('2026-12-10T10:00:00Z'));

    const deletedIds = prisma.event.deleteMany.mock.calls.flatMap((c: any) => c[0].where.id.in);
    expect(deletedIds).toContain('rev-e1');
    expect(storage.deletePrivateObject).toHaveBeenCalled();
    const created = prisma.event.createMany.mock.calls.flatMap((c: any) => c[0].data);
    expect(created.some((e: any) => e.data.field === 'review')).toBe(false);
  });
});
