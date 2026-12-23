import { AccountDeletionService } from './account-deletion.service';

/** Audits #24/#25/#26: erasure must cover parts-order shipping identity, otp_sends rows,
 *  unfinalized uploads, and must not drop the registry row of a file it failed to delete. */
describe('AccountDeletionService erasure boundary (audit #24, #25, #26)', () => {
  let service: AccountDeletionService;
  let prisma: any;
  let tx: any;
  let storage: any;

  const USER = {
    id: 'u1',
    role: 'CUSTOMER',
    phone: '+917400001111',
    deletedAt: null,
    customerProfile: { id: 'c1' },
    providerProfile: null,
  };

  beforeEach(() => {
    tx = {
      user: { update: jest.fn() },
      refreshToken: { updateMany: jest.fn() },
      pushToken: { deleteMany: jest.fn() },
      notification: { deleteMany: jest.fn() },
      oTP: { deleteMany: jest.fn() },
      otpSend: { deleteMany: jest.fn() },
      message: { updateMany: jest.fn() },
      customerProfile: { update: jest.fn() },
      vehicle: { updateMany: jest.fn() },
      serviceRequest: { updateMany: jest.fn() },
      booking: { updateMany: jest.fn() },
      requestMedia: { deleteMany: jest.fn() },
      sparePartOrder: { updateMany: jest.fn() },
      driverBooking: { updateMany: jest.fn() },
      providerProfile: { update: jest.fn() },
      quotation: { updateMany: jest.fn() },
      sparePart: { updateMany: jest.fn() },
      driverProfile: { updateMany: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(USER) },
      booking: { count: jest.fn().mockResolvedValue(0) },
      payment: { count: jest.fn().mockResolvedValue(0) },
      sparePartOrder: { count: jest.fn().mockResolvedValue(0) },
      driverBooking: { count: jest.fn().mockResolvedValue(0) },
      uploadedObject: {
        findMany: jest.fn().mockResolvedValue([{ key: 'damage-requests/u1/clean.jpg' }]),
        deleteMany: jest.fn(),
      },
      pendingUpload: {
        findMany: jest.fn().mockResolvedValue([{ key: 'damage-requests/u1/raw.jpg' }]),
        deleteMany: jest.fn(),
      },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    storage = { deletePrivateObject: jest.fn().mockResolvedValue(undefined) };
    service = new AccountDeletionService(prisma, storage, undefined);
  });

  it('#24 nulls shipping name/phone/address on retained parts orders and keeps the OTP send log', async () => {
    await service.deleteAccount('u1');
    expect(tx.sparePartOrder.updateMany).toHaveBeenCalledWith({
      where: { customerId: 'c1' },
      data: { shippingName: null, shippingPhone: null, shippingAddress: null },
    });
    // The OTP send log stays (48 h): deleting it would reset the phone's daily send limit.
    expect(tx.otpSend.deleteMany).not.toHaveBeenCalled();
  });

  it('#26 selects the user\'s unfinalized uploads by key prefix and deletes their objects', async () => {
    await service.deleteAccount('u1');
    const arg = prisma.pendingUpload.findMany.mock.calls[0][0];
    const prefixes = arg.where.OR.map((clause: any) => clause.key.startsWith);
    expect(prefixes).toContain('damage-requests/u1/');
    expect(prefixes).toContain('verification-documents/u1/');
    expect(storage.deletePrivateObject).toHaveBeenCalledWith('damage-requests/u1/raw.jpg');
    expect(prisma.pendingUpload.deleteMany).toHaveBeenCalledWith({
      where: { key: { in: ['damage-requests/u1/raw.jpg'] } },
    });
  });

  it('#25 keeps the registry rows of objects whose delete failed', async () => {
    storage.deletePrivateObject.mockImplementation(async (key: string) => {
      if (key === 'damage-requests/u1/clean.jpg') throw new Error('S3 down');
    });
    await service.deleteAccount('u1');
    // The failed finalized key keeps its row (the cleanup reaper re-drives it);
    // the successful pending key is dropped.
    expect(prisma.uploadedObject.deleteMany).not.toHaveBeenCalled();
    expect(prisma.pendingUpload.deleteMany).toHaveBeenCalledWith({
      where: { key: { in: ['damage-requests/u1/raw.jpg'] } },
    });
  });

  it('#25 drops registry rows only for keys whose object delete succeeded', async () => {
    storage.deletePrivateObject.mockImplementation(async (key: string) => {
      if (key === 'damage-requests/u1/raw.jpg') throw new Error('S3 down');
    });
    await service.deleteAccount('u1');
    expect(prisma.uploadedObject.deleteMany).toHaveBeenCalledWith({
      where: { ownerId: 'u1', key: { in: ['damage-requests/u1/clean.jpg'] } },
    });
    expect(prisma.pendingUpload.deleteMany).not.toHaveBeenCalled();
  });
});
