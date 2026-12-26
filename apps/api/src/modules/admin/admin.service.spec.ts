import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { formatRef } from '@weyro/api-contracts';
import { AdminService, documentsVersion } from './admin.service';
import type { PaymentsService } from '../payments/payments.service';

describe('AdminService.refundBooking (one refund path with cancellations)', () => {
  let service: AdminService;
  let prisma: any;
  let payments: { refundCapturedBookingPayment: jest.Mock<any> };

  beforeEach(() => {
    prisma = { booking: { findUnique: jest.fn() }, outboxEvent: { create: jest.fn<any>().mockResolvedValue({}) } };
    payments = {
      refundCapturedBookingPayment: jest.fn<any>().mockResolvedValue({ status: 'REFUND_PENDING', refundId: 'refund-1' }),
    };
    service = new AdminService(prisma, payments as unknown as PaymentsService);
  });

  const booking = (status: string) => ({
    id: 'bk-1',
    ref: 'J-261127-0042-6',
    deletedAt: null,
    customer: { userId: 'user-1' },
    payments: [{ id: 'pay-1', status, amount: 4200, gatewayPaymentId: 'pay_gw_1' }],
  });

  it('refunds a captured payment through the shared refund path, as the admin', async () => {
    prisma.booking.findUnique.mockResolvedValue(booking('CAPTURED'));
    const result = await service.refundBooking('bk-1', 'admin-1');
    expect(payments.refundCapturedBookingPayment).toHaveBeenCalledWith('pay-1', {
      reason: 'admin_refund',
      actorId: 'admin-1',
      actorRole: 'ADMIN',
    });
    expect(result).toMatchObject({ status: 'REFUND_PENDING', refundId: 'refund-1' });
    expect(prisma.outboxEvent.create.mock.calls[0][0].data.payload).toMatchObject({ userId: 'user-1', title: 'Refund sent' });
  });

  it('BUG-08: never starts a second refund while one is in progress', async () => {
    prisma.booking.findUnique.mockResolvedValue(booking('REFUND_PENDING'));
    const result = await service.refundBooking('bk-1', 'admin-1');
    expect(payments.refundCapturedBookingPayment).not.toHaveBeenCalled();
    expect(result.status).toBe('REFUND_PENDING');
  });

  it('refuses a payment already paid out to the provider (RELEASED)', async () => {
    prisma.booking.findUnique.mockResolvedValue(booking('RELEASED'));
    await expect(service.refundBooking('bk-1', 'admin-1')).rejects.toThrow('Only a captured payment can be refunded');
    expect(payments.refundCapturedBookingPayment).not.toHaveBeenCalled();
  });

  it('reports a refund Razorpay refused, leaving the payment unchanged', async () => {
    prisma.booking.findUnique.mockResolvedValue(booking('CAPTURED'));
    payments.refundCapturedBookingPayment.mockResolvedValue({ status: 'FAILED', refundId: 'refund-1' });
    await expect(service.refundBooking('bk-1', 'admin-1')).rejects.toThrow('Razorpay refused the refund');
  });
});

describe('AdminService.verifyProvider', () => {
  let service: AdminService;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      providerProfile: {
        findFirst: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn(),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      outboxEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    // Pass-through transaction: the checks below on prisma.* see the transaction's writes.
    prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
    service = new AdminService(prisma, {} as PaymentsService);
  });

  const docs = { 'GST certificate': 'verification-documents/u1/gst.pdf' };

  it('writes the decision and its audit row in one transaction (audit 23 Dec #12)', async () => {
    const tx = {
      providerProfile: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'provider-1', verificationStatus: 'REJECTED', createdAt: new Date() }),
      },
      $queryRaw: jest.fn().mockResolvedValue([{ verificationStatus: 'PENDING' }]),
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      outboxEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma.$transaction = jest.fn(async (fn: any) => fn(tx));
    prisma.providerProfile.findFirst.mockResolvedValue({ id: 'provider-1', userId: 'u1', verificationStatus: 'PENDING', verificationDocuments: docs, createdAt: new Date() });

    await service.verifyProvider('provider-1', { status: 'REJECTED' } as any, 'admin-1');

    expect(tx.providerProfile.updateMany).toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'provider.verify' }) }));
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(prisma.providerProfile.updateMany).not.toHaveBeenCalled();
    // Same transaction, so a decision that fails sends no alert.
    expect(tx.outboxEvent.create).toHaveBeenCalledTimes(1);
  });

  it('sends no alert when the decision fails', async () => {
    prisma.providerProfile.findFirst.mockResolvedValue({ id: 'provider-1', userId: 'u1', verificationStatus: 'PENDING', verificationDocuments: docs });
    prisma.providerProfile.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.verifyProvider('provider-1', { status: 'REJECTED' } as any, 'admin-1')).rejects.toThrow();
    expect(prisma.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('records approval with reviewer and audit trail', async () => {
    prisma.providerProfile.findFirst.mockResolvedValue({
      id: 'provider-1',
      businessName: 'Deccan Auto Care',
      providerType: 'GARAGE',
      phone: '+919876543210',
      address: 'Indiranagar, Bengaluru',
      verificationStatus: 'PENDING',
      verificationDocuments: docs,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });
    prisma.providerProfile.findUniqueOrThrow.mockResolvedValue({
      id: 'provider-1',
      businessName: 'Deccan Auto Care',
      providerType: 'GARAGE',
      phone: '+919876543210',
      address: 'Indiranagar, Bengaluru',
      verificationStatus: 'VERIFIED',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });

    const result = await service.verifyProvider(
      'provider-1',
      { status: 'VERIFIED', auditorNotes: 'GST and ID checked', documentsVersion: documentsVersion(docs, 'PENDING') },
      'admin-1',
    );

    // Lands only if the business is still as reviewed: same documents, same status (lifecycle #4).
    expect(prisma.providerProfile.updateMany).toHaveBeenCalledWith({
      where: { id: 'provider-1', verificationStatus: 'PENDING', verificationDocuments: { equals: docs } },
      data: expect.objectContaining({
        verificationStatus: 'VERIFIED',
        verifiedBy: 'admin-1',
        auditorNotes: 'GST and ID checked',
        verifiedAt: expect.any(Date),
      }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'provider.verify',
        actorId: 'admin-1',
        actorRole: 'ADMIN',
        entityId: 'provider-1',
      }),
    });
    expect(result.verificationStatus).toBe('VERIFIED');
  });

  it('suspending: cuts sessions, refreshes the public profile, and tells each affected customer once', async () => {
    const row = {
      id: 'provider-1', userId: 'usr-p', businessName: 'Deccan Auto Care', providerType: 'GARAGE',
      phone: '', address: '', verificationStatus: 'VERIFIED', createdAt: new Date(),
    };
    prisma.providerProfile.findFirst.mockResolvedValue(row);
    prisma.providerProfile.findUniqueOrThrow.mockResolvedValue({ ...row, verificationStatus: 'SUSPENDED' });
    prisma.booking = { findMany: jest.fn().mockResolvedValue([{ customer: { userId: 'c1' } }, { customer: { userId: 'c2' } }]) };
    prisma.driverBooking = { findMany: jest.fn().mockResolvedValue([]) };
    prisma.sparePartOrder = { findMany: jest.fn().mockResolvedValue([{ customer: { userId: 'c1' } }]) };
    prisma.outboxEvent = { createMany: jest.fn().mockResolvedValue({ count: 2 }) };
    const revocation = { revokeUser: jest.fn() };
    const cache = { del: jest.fn() };
    service = new AdminService(prisma, {} as PaymentsService, undefined, revocation as any, cache as any);

    await service.verifyProvider('provider-1', { status: 'SUSPENDED' }, 'admin-1');

    expect(revocation.revokeUser).toHaveBeenCalledWith('usr-p');
    expect(cache.del).toHaveBeenCalledWith('provider:public:provider-1');
    const sent = prisma.outboxEvent.createMany.mock.calls[0][0].data;
    expect(sent.map((e: any) => e.payload.userId)).toEqual(['c1', 'c2']);
    expect(sent[0].payload.title).toBe('Deccan Auto Care is paused on Weyro');
  });

  it('suspending what another admin suspended a moment ago tells nobody twice', async () => {
    const row = { id: 'provider-1', userId: 'usr-p', verificationStatus: 'VERIFIED', createdAt: new Date() };
    prisma.providerProfile.findFirst.mockResolvedValue(row);
    prisma.$queryRaw.mockResolvedValue([{ verificationStatus: 'SUSPENDED' }]);
    prisma.providerProfile.findUniqueOrThrow.mockResolvedValue({ ...row, verificationStatus: 'SUSPENDED' });
    const revocation = { revokeUser: jest.fn() };
    service = new AdminService(prisma, {} as PaymentsService, undefined, revocation as any);

    await service.verifyProvider('provider-1', { status: 'SUSPENDED' }, 'admin-1');

    expect(revocation.revokeUser).not.toHaveBeenCalled();
    expect(prisma.auditLog.create.mock.calls[0][0].data.oldValues).toEqual({ status: 'SUSPENDED' });
  });

  it('rejects a missing provider', async () => {
    prisma.providerProfile.findFirst.mockResolvedValue(null);

    await expect(
      service.verifyProvider('missing', { status: 'VERIFIED' }, 'admin-1'),
    ).rejects.toThrow('not found');
    expect(prisma.providerProfile.updateMany).not.toHaveBeenCalled();
  });

  it('lifecycle #4: approval is refused without, or with a stale, document fingerprint', async () => {
    prisma.providerProfile.findFirst.mockResolvedValue({ id: 'provider-1', verificationStatus: 'PENDING', verificationDocuments: docs });
    await expect(service.verifyProvider('provider-1', { status: 'VERIFIED' }, 'admin-1')).rejects.toThrow('changed since you opened it');
    await expect(
      service.verifyProvider('provider-1', { status: 'VERIFIED', documentsVersion: documentsVersion({ other: 'x' }, 'PENDING') }, 'admin-1'),
    ).rejects.toThrow('changed since you opened it');
    expect(prisma.providerProfile.updateMany).not.toHaveBeenCalled();
  });

  it('lifecycle #4 review: a suspend is not tied to the documents (it lands even mid re-upload)', async () => {
    prisma.providerProfile.findFirst.mockResolvedValue({ id: 'provider-1', userId: 'u', verificationStatus: 'VERIFIED', verificationDocuments: docs });
    prisma.providerProfile.findUniqueOrThrow.mockResolvedValue({ id: 'provider-1', verificationStatus: 'SUSPENDED', createdAt: new Date() });
    prisma.booking = { findMany: jest.fn().mockResolvedValue([]) };
    prisma.driverBooking = { findMany: jest.fn().mockResolvedValue([]) };
    prisma.sparePartOrder = { findMany: jest.fn().mockResolvedValue([]) };
    await service.verifyProvider('provider-1', { status: 'SUSPENDED' }, 'admin-1');
    expect(prisma.providerProfile.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'provider-1' } }));
  });

  it('lifecycle #4: documents swapped between the read and the write make the approval fail', async () => {
    prisma.providerProfile.findFirst.mockResolvedValue({ id: 'provider-1', verificationStatus: 'PENDING', verificationDocuments: docs });
    prisma.providerProfile.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.verifyProvider('provider-1', { status: 'VERIFIED', documentsVersion: documentsVersion(docs, 'PENDING') }, 'admin-1'),
    ).rejects.toThrow('changed since you opened it');
  });
});

describe('AdminService.lookup by Weyro reference number', () => {
  const ref = (type: Parameters<typeof formatRef>[0]) => formatRef(type, '261127', 42);
  const any = () => jest.fn<any>();
  const prisma: any = {
    serviceRequest: { findUnique: any() },
    quotation: { findUnique: any() },
    booking: { findUnique: any() },
    sparePartOrder: { findUnique: any() },
    driverBooking: { findUnique: any() },
    payment: { findUnique: any() },
    refund: { findUnique: any() },
  };
  const service = new AdminService(prisma, {} as PaymentsService);

  it('refuses a mistyped number before touching the database', async () => {
    const good = ref('J');
    const wrong = good.slice(0, -1) + String((Number(good.slice(-1)) + 1) % 10);
    await expect(service.lookup(wrong)).rejects.toThrow('not a valid Weyro reference');
    expect(prisma.booking.findUnique).not.toHaveBeenCalled();
  });

  it('each type letter looks in its own table, by the cleaned-up number', async () => {
    const tables: [string, string][] = [
      ['R', 'serviceRequest'], ['Q', 'quotation'], ['J', 'booking'], ['O', 'sparePartOrder'],
      ['T', 'driverBooking'], ['P', 'payment'], ['F', 'refund'],
    ];
    for (const [type, table] of tables) {
      prisma[table].findUnique.mockResolvedValueOnce(null);
      const typed = ref(type as any).toLowerCase().replace(/-/g, ' '); // how someone might type it
      await expect(service.lookup(typed)).rejects.toThrow(`has the reference ${ref(type as any)}`);
      expect(prisma[table].findUnique).toHaveBeenLastCalledWith(expect.objectContaining({ where: { ref: ref(type as any) } }));
    }
  });

  it('a refund shows its payment and job', async () => {
    prisma.refund.findUnique.mockResolvedValueOnce({
      id: 'rf-1', status: 'PROCESSED', amount: 500, createdAt: new Date(),
      payment: { ref: 'P-261127-0001-x', booking: { ref: 'J-261127-0001-x' } },
    });
    const r = await service.lookup(ref('F'));
    expect(r).toMatchObject({ label: 'Refund', amount: 500, linked: ['P-261127-0001-x', 'J-261127-0001-x'] });
  });
});

describe('AdminService.getOverview money in', () => {
  const any = () => jest.fn<any>();
  function prismaWith() {
    return {
      serviceRequest: { count: any().mockResolvedValue(3) },
      quotation: { count: any().mockResolvedValue(2) },
      booking: { count: any().mockResolvedValue(1) },
      providerProfile: { count: any().mockResolvedValue(4) },
      payment: { aggregate: any().mockResolvedValue({ _sum: { amount: 6950 } }) },
      sparePartOrder: { aggregate: any().mockResolvedValue({ _sum: { totalAmount: 43852 } }) },
      driverBooking: { aggregate: any().mockResolvedValue({ _sum: { totalAmount: 598 } }) },
    } as any;
  }

  it('counts paid parts orders and finished trips, not just job payments (was "₹0 collected")', async () => {
    const prisma = prismaWith();
    const r = await new AdminService(prisma, {} as PaymentsService).getOverview();
    expect(r.moneyIn).toEqual({ total: 6950 + 43852 + 598, jobs: 6950, parts: 43852, trips: 598 });
  });

  it('leaves out refunded and deleted orders, and deleted records in every count', async () => {
    const prisma = prismaWith();
    await new AdminService(prisma, {} as PaymentsService).getOverview();
    expect(prisma.sparePartOrder.aggregate.mock.calls[0][0].where).toMatchObject({ deletedAt: null, refundedAt: null, paidAt: { not: null } });
    for (const model of ['serviceRequest', 'quotation', 'booking', 'providerProfile']) {
      for (const [args] of prisma[model].count.mock.calls) expect(args.where.deletedAt).toBeNull();
    }
  });

  it('adds up in the database instead of loading every payment', async () => {
    const prisma = prismaWith();
    await new AdminService(prisma, {} as PaymentsService).getOverview();
    expect(prisma.payment.aggregate).toHaveBeenCalledTimes(1);
    expect(prisma.payment.findMany).toBeUndefined();
  });
});
