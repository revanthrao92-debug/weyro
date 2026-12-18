import { ConflictException } from '@nestjs/common';
import { QuotationsService } from './quotations.service';
import { BookingsService } from './bookings.service';

/** Audit #33: withdraw must be compare-and-set, so it can't overwrite an accepted quote. */
describe('withdrawQuotation compare-and-set (audit #33)', () => {
  let service: QuotationsService;
  let mockPrisma: any;
  let mockNotifications: any;

  const provider = { sub: 'usr-prov', role: 'PROVIDER', providerProfileId: 'prov-1' } as any;

  beforeEach(() => {
    mockPrisma = {
      quotation: {
        findUnique: jest.fn().mockResolvedValue({ id: 'q1', providerId: 'prov-1', status: 'PENDING' }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'q1', status: 'WITHDRAWN' }),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockNotifications = { sendPushNotification: jest.fn().mockResolvedValue({}) };
    service = new QuotationsService(mockPrisma, mockNotifications);
  });

  it('claims the quote with a status-conditioned updateMany, never a blind update', async () => {
    await service.withdrawQuotation('q1', provider);
    expect(mockPrisma.quotation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'q1', status: 'PENDING' } }),
    );
    expect(mockPrisma.quotation.update).not.toHaveBeenCalled();
  });

  it('throws Conflict when the quote was accepted between read and write', async () => {
    mockPrisma.quotation.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.withdrawQuotation('q1', provider)).rejects.toThrow(ConflictException);
  });
});

/**
 * Audit #31: repeating the current status notifies nobody. It still runs (review 2026-12-15):
 * notes sent with the current status are saved, and re-sending CANCELLED can retry a refund.
 */
describe('booking updateStatus no-op on unchanged status (audit #31)', () => {
  let service: BookingsService;
  let mockPrisma: any;
  let mockNotifications: any;

  const customer = { sub: 'usr-cust', role: 'CUSTOMER', customerProfileId: 'cust-1' } as any;

  const booking = () => ({
    id: 'b1',
    ref: 'J-1',
    status: 'CONFIRMED',
    customerId: 'cust-1',
    providerId: 'prov-1',
    deletedAt: null,
    payments: [],
    quotation: { id: 'q1', request: { title: 'Brake noise', category: 'REPAIR' } },
    customer: { id: 'cust-1', firstName: 'Rohit', lastName: 'S' },
    provider: { id: 'prov-1', businessName: 'Garage' },
  });

  beforeEach(() => {
    mockPrisma = {
      booking: { findUnique: jest.fn().mockResolvedValue(booking()), updateMany: jest.fn() },
      customerProfile: { findUnique: jest.fn() },
      providerProfile: { findUnique: jest.fn() },
      auditLog: { create: jest.fn() },
      $transaction: jest.fn(),
    };
    mockNotifications = { sendPushNotification: jest.fn().mockResolvedValue({}) };
    service = new BookingsService(mockPrisma, mockNotifications);
  });

  const txWith = (status: string) => (fn: any) => fn({
    booking: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ ...booking(), status }),
    },
    auditLog: { create: jest.fn() },
    serviceRequest: { updateMany: jest.fn() },
    providerProfile: { update: jest.fn() },
  });

  it('saves what was sent with the current status but notifies nobody', async () => {
    mockPrisma.$transaction.mockImplementation(txWith('CONFIRMED'));
    mockPrisma.customerProfile.findUnique.mockResolvedValue({ userId: 'usr-cust' });
    mockPrisma.providerProfile.findUnique.mockResolvedValue({ userId: 'usr-prov', businessName: 'Garage' });
    const result = await service.updateStatus('b1', customer, 'CONFIRMED');
    expect(result).toBeTruthy();
    expect(mockPrisma.$transaction).toHaveBeenCalled();
    expect(mockNotifications.sendPushNotification).not.toHaveBeenCalled();
  });

  it('still processes a real transition', async () => {
    mockPrisma.$transaction.mockImplementation((fn: any) => fn({
      booking: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ ...booking(), status: 'CANCELLED' }),
      },
      auditLog: { create: jest.fn() },
      serviceRequest: { updateMany: jest.fn() },
      providerProfile: { update: jest.fn() },
    }));
    mockPrisma.customerProfile.findUnique.mockResolvedValue({ userId: 'usr-cust' });
    mockPrisma.providerProfile.findUnique.mockResolvedValue({ userId: 'usr-prov', businessName: 'Garage' });
    const result = await service.updateStatus('b1', customer, 'CANCELLED');
    expect(result).toBeTruthy();
    expect(mockPrisma.$transaction).toHaveBeenCalled();
    // A real change does notify the other party.
    expect(mockNotifications.sendPushNotification).toHaveBeenCalled();
  });
});
