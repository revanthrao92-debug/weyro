import { UploadsCleanupService } from './uploads-cleanup.service';

/** Audit #25: finalized objects of deleted accounts must be reaped (account deletion
 *  keeps the registry row when the object delete failed). This is #25's retry loop; the #37
 *  per-account cap lives in uploads.controller.ts (MAX_FILES_PER_ACCOUNT). */
describe('UploadsCleanupService deleted-account reaper (audit #25)', () => {
  let service: UploadsCleanupService;
  let prisma: any;
  let advisoryLock: any;
  let storage: any;

  beforeEach(() => {
    prisma = {
      uploadedObject: {
        findMany: jest.fn().mockResolvedValue([{ key: 'k1' }, { key: 'k2' }]),
        delete: jest.fn().mockResolvedValue({}),
      },
    };
    advisoryLock = { tryLock: jest.fn().mockResolvedValue(true), release: jest.fn().mockResolvedValue(undefined) };
    storage = { deletePrivateObject: jest.fn().mockResolvedValue(undefined) };
    service = new UploadsCleanupService(prisma, advisoryLock, storage);
  });

  it('deletes object then row, and keeps the row when the object delete fails', async () => {
    storage.deletePrivateObject.mockImplementation(async (key: string) => {
      if (key === 'k2') throw new Error('S3 down');
    });
    const removed = await service.reapDeletedAccountObjects();
    expect(removed).toBe(1);
    expect(prisma.uploadedObject.delete).toHaveBeenCalledTimes(1);
    expect(prisma.uploadedObject.delete).toHaveBeenCalledWith({ where: { key: 'k1' } });
    expect(advisoryLock.release).toHaveBeenCalledWith('uploads-reap');
  });

  it('selects only objects whose owner is deleted', async () => {
    await service.reapDeletedAccountObjects();
    expect(prisma.uploadedObject.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { owner: { deletedAt: { not: null } } } }),
    );
  });

  it('does nothing while another replica holds the lock', async () => {
    advisoryLock.tryLock.mockResolvedValue(false);
    expect(await service.reapDeletedAccountObjects()).toBe(0);
    expect(storage.deletePrivateObject).not.toHaveBeenCalled();
  });
});
