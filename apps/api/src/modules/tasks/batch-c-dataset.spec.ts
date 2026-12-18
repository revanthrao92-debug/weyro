import { DatasetService } from './dataset.service';
import { TRAINING_TEXT_CLEANER_VERSION } from '@weyro/api-contracts';

/** Audit #36: when a record's text is cleared/deleted, the stored dataset copy must go too. */
describe('DatasetService.captureText cleared rows (audit #36)', () => {
  let service: DatasetService;
  let prisma: any;
  let storage: any;
  const day = new Date('2026-12-01T10:00:00Z');

  beforeEach(() => {
    prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]), // no stale cleaner versions
      event: {
        findFirst: jest.fn().mockResolvedValue({ id: 'e0' }), // not the first run
        findMany: jest.fn().mockResolvedValue([
          { id: 'e1', entityRef: 'R-1', occurredAt: day, data: { field: 'title', text: 'Noise', v: TRAINING_TEXT_CLEANER_VERSION } },
          { id: 'e2', entityRef: 'R-1', occurredAt: day, data: { field: 'description', text: 'old detail', v: TRAINING_TEXT_CLEANER_VERSION } },
        ]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      serviceRequest: {
        findMany: jest.fn().mockResolvedValue([
          // description cleared by the user; title unchanged.
          { ref: 'R-1', title: 'Noise', description: '', customer: { firstName: 'Asha', lastName: 'B' } },
        ]),
      },
      quotation: { findMany: jest.fn().mockResolvedValue([]) },
      booking: { findMany: jest.fn().mockResolvedValue([]) },
      review: { findMany: jest.fn().mockResolvedValue([]) },
      driverBooking: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (ops: any) => Promise.all(ops)),
    };
    storage = { deletePrivateObject: jest.fn().mockResolvedValue(undefined) };
    service = new DatasetService(prisma, { tryLock: jest.fn(), release: jest.fn() } as any, storage);
  });

  it('deletes the recorded event of a cleared field and marks its day stale', async () => {
    await service.captureText(new Date('2026-12-10T10:00:00Z'));
    const deleteArgs = prisma.event.deleteMany.mock.calls.map((c: any) => c[0]);
    const deletedIds = deleteArgs.flatMap((a: any) => a.where.id.in);
    expect(deletedIds).toContain('e2');
    // The day file holding the cleared text is deleted so the export rewrites it.
    expect(storage.deletePrivateObject).toHaveBeenCalled();
  });

  it('does not record a new event for the cleared field', async () => {
    await service.captureText(new Date('2026-12-10T10:00:00Z'));
    const created = prisma.event.createMany.mock.calls.flatMap((c: any) => c[0].data);
    expect(created.some((e: any) => e.data.field === 'description')).toBe(false);
  });
});
