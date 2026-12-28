import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { QuotationsService } from './quotations.service';
import { BookingsService } from './bookings.service';
import { serializeBooking } from './booking-serializer';

describe('QuotationsService authorization and state regressions', () => {
  let service: QuotationsService;
  let bookings: BookingsService;
  let mockPrisma: any;
  let mockNotifications: any;

  beforeEach(() => {
    mockPrisma = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      quotation: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn(),
      },
      booking: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      serviceRequest: {
        findUnique: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
      },
      providerProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      $transaction: jest.fn(),
    };

    mockNotifications = {
      sendPushNotification: jest.fn().mockResolvedValue({}),
    };

    service = new QuotationsService(mockPrisma, mockNotifications);
    bookings = new BookingsService(mockPrisma, mockNotifications);
  });

  const owner = {
    sub: 'usr-owner',
    email: 'owner@example.com',
    role: 'CUSTOMER',
    customerProfileId: 'cust-1',
  } as any;

  const intruder = {
    sub: 'usr-intruder',
    email: 'intruder@example.com',
    role: 'CUSTOMER',
    customerProfileId: 'cust-2',
  } as any;

  function quoteForOwner(overrides: Record<string, any> = {}) {
    return {
      id: 'quote-1',
      requestId: 'req-1',
      providerId: 'prov-1',
      status: 'PENDING',
      request: {
        id: 'req-1',
        customerId: 'cust-1',
        status: 'QUOTES_RECEIVED',
        expiresAt: new Date(Date.now() + 60_000),
      },
      provider: { id: 'prov-1' },
      ...overrides,
    };
  }

  describe('accept', () => {
    it('rejects a non-owner before reading any booking (IDOR regression)', async () => {
      mockPrisma.quotation.findUnique.mockResolvedValue(quoteForOwner());

      await expect(
        service.accept('quote-1', intruder, {} as any),
      ).rejects.toThrow(ForbiddenException);

      expect(mockPrisma.booking.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('returns an existing booking only after ownership is verified', async () => {
      const existingBooking = { id: 'booking-1', quotationId: 'quote-1' };
      mockPrisma.quotation.findUnique.mockResolvedValue(quoteForOwner());
      mockPrisma.booking.findUnique.mockResolvedValue(existingBooking);

      const result = await service.accept('quote-1', owner, {} as any);

      expect(result).toEqual({
        id: 'booking-1',
        quotationId: 'quote-1',
        customer: null,
        provider: null,
        payments: [],
        etaMinutes: null,
        providerLatitude: null,
        providerLongitude: null,
      });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects acceptance when the service request has expired', async () => {
      mockPrisma.quotation.findUnique.mockResolvedValue(
        quoteForOwner({
          request: {
            id: 'req-1',
            customerId: 'cust-1',
            status: 'QUOTES_RECEIVED',
            expiresAt: new Date(Date.now() - 60_000),
          },
        }),
      );

      await expect(
        service.accept('quote-1', owner, {} as any),
      ).rejects.toThrow(BadRequestException);

      expect(mockPrisma.booking.findUnique).not.toHaveBeenCalled();
    });
    it('still lets the customer accept after new quotes have stopped', async () => {
      const existingBooking = { id: 'booking-1', quotationId: 'quote-1' };
      mockPrisma.quotation.findUnique.mockResolvedValue(
        quoteForOwner({
          request: {
            id: 'req-1',
            customerId: 'cust-1',
            status: 'QUOTES_RECEIVED',
            quotesUntil: new Date(Date.now() - 60_000),
            expiresAt: new Date(Date.now() + 6 * 86_400_000),
          },
        }),
      );
      mockPrisma.booking.findUnique.mockResolvedValue(existingBooking);

      await expect(service.accept('quote-1', owner, {} as any)).resolves.toMatchObject({ id: 'booking-1' });
    });
  });

  describe('create', () => {
    function setupTransaction(currentStatus: string, createdQuote: any) {
      const tx = {
        serviceRequest: {
          findUnique: jest.fn().mockResolvedValue({
            status: currentStatus,
            expiresAt: new Date(Date.now() + 60_000),
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        quotation: {
          findUnique: jest.fn().mockResolvedValue(null), // no earlier quote from this provider
          create: jest.fn().mockResolvedValue(createdQuote),
          update: jest.fn().mockResolvedValue(createdQuote),
        },
      };

      mockPrisma.$transaction.mockImplementation((callback: any) =>
        callback(tx),
      );
      return tx;
    }

    it('BUG-22: a provider who withdrew can quote again; the old row is reopened with the new terms', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        status: 'QUOTES_RECEIVED',
        category: 'REPAIR',
        expiresAt: new Date(Date.now() + 60_000),
        customer: { userId: 'usr-c' },
      });
      mockPrisma.providerProfile.findUnique.mockResolvedValue({ providerType: 'MECHANIC' });
      const tx = setupTransaction('QUOTES_RECEIVED', { id: 'q-old', status: 'PENDING', provider: {} });
      tx.quotation.findUnique.mockResolvedValue({ id: 'q-old', status: 'WITHDRAWN' });

      await service.create('req-1', 'prov-1', { labourCost: 2500, partsCost: 0 } as any);

      expect(tx.quotation.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'q-old' },
          data: expect.objectContaining({ status: 'PENDING', labourCost: 2500, totalCost: 2500 }),
        }),
      );
      expect(tx.quotation.create).not.toHaveBeenCalled();
    });

    it('maps a duplicate quote unique-constraint error to 409', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        title: 'Bumper repair',
        status: 'OPEN',
        expiresAt: new Date(Date.now() + 60_000),
        customer: { userId: 'usr-cust' },
      });

      const duplicate = new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed',
        { code: 'P2002', clientVersion: '6.19.3', meta: {} },
      );

      const tx = {
        serviceRequest: {
          findUnique: jest.fn().mockResolvedValue({
            status: 'OPEN',
            expiresAt: new Date(Date.now() + 60_000),
          }),
          updateMany: jest.fn(),
        },
        quotation: {
          // A concurrent duplicate: no withdrawn row to reopen, so the create hits the unique index.
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockRejectedValue(duplicate),
        },
      };

      mockPrisma.$transaction.mockImplementation((callback: any) =>
        callback(tx),
      );

      await expect(
        service.create('req-1', 'prov-1', {
          partsCost: 100,
          labourCost: 50,
          shippingCost: 10,
        } as any),
      ).rejects.toThrow(ConflictException);

      expect(tx.serviceRequest.updateMany).not.toHaveBeenCalled();
      expect(mockNotifications.sendPushNotification).not.toHaveBeenCalled();
    });

    it('only promotes an OPEN request and labels a verified provider', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        title: 'Bumper repair',
        status: 'OPEN',
        expiresAt: new Date(Date.now() + 60_000),
        customer: { userId: 'usr-cust' },
      });

      const createdQuote = {
        id: 'quote-1',
        totalCost: 160,
        provider: { id: 'prov-1', verificationStatus: 'VERIFIED', auditorNotes: 'private' },
      };
      const tx = setupTransaction('OPEN', createdQuote);

      const result = await service.create('req-1', 'prov-1', {
        partsCost: 100,
        labourCost: 50,
        shippingCost: 10,
      } as any);

      expect(result).toMatchObject({ id: 'quote-1', totalCost: 160, provider: { id: 'prov-1', verificationStatus: 'VERIFIED' } });
      expect(result.provider).not.toHaveProperty('auditorNotes'); // the admin's private note
      expect(tx.serviceRequest.updateMany).toHaveBeenCalledWith({
        where: { id: 'req-1', status: 'OPEN' },
        data: { status: 'QUOTES_RECEIVED' },
      });
      expect(mockNotifications.sendPushNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.stringContaining('A verified provider'),
        }),
      );
    });

    it('does not claim verification when the provider row is not verified', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        title: 'Bumper repair',
        status: 'QUOTES_RECEIVED',
        expiresAt: new Date(Date.now() + 60_000),
        customer: { userId: 'usr-cust' },
      });

      setupTransaction('QUOTES_RECEIVED', {
        id: 'quote-1',
        totalCost: 100,
        provider: { id: 'prov-1', verificationStatus: 'PENDING' },
      });

      await service.create('req-1', 'prov-1', {
        partsCost: 100,
      } as any);

      expect(mockNotifications.sendPushNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.stringContaining('A provider sent a quote of'),
        }),
      );
    });

    it('stops new quotes after the 24-hour window even though the request has not expired', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        title: 'Bumper repair',
        status: 'QUOTES_RECEIVED',
        quotesUntil: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 6 * 86_400_000),
        customer: { userId: 'usr-cust' },
      });
      const tx = setupTransaction('QUOTES_RECEIVED', { id: 'never' });

      await expect(
        service.create('req-1', 'prov-1', { partsCost: 100, etaDescription: '2 days' } as any),
      ).rejects.toThrow('stopped taking quotes');
      expect(tx.quotation.create).not.toHaveBeenCalled();
    });

    it('stores "can start" + "takes about" and writes the plain text for older apps', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        title: 'Bumper repair',
        status: 'OPEN',
        expiresAt: new Date(Date.now() + 60_000),
        customer: { userId: 'usr-cust' },
      });
      const tx = setupTransaction('OPEN', { id: 'quote-1', totalCost: 100, provider: { id: 'prov-1' } });
      const startsAt = new Date(Date.now() + 86_400_000).toISOString();

      await service.create('req-1', 'prov-1', { partsCost: 100, startsAt, durationHours: 24 } as any);

      const data = tx.quotation.create.mock.calls[0][0].data;
      expect(data.startsAt).toEqual(new Date(startsAt));
      expect(data.durationHours).toBe(24);
      expect(data.etaDescription).toMatch(/^Can start .*, takes about 1 day \(ready by .*\)$/);
    });

    it('rejects a quote when the request is no longer open', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        title: 'Bumper repair',
        status: 'ACCEPTED',
        expiresAt: new Date(Date.now() + 60_000),
        customer: { userId: 'usr-cust' },
      });

      const tx = setupTransaction('ACCEPTED', { id: 'never' });

      await expect(
        service.create('req-1', 'prov-1', { partsCost: 100 } as any),
      ).rejects.toThrow(BadRequestException);

      expect(tx.quotation.create).not.toHaveBeenCalled();
    });

    it('prices towing quotations from distance and the provider tariff', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-tow',
        title: 'Tow to Whitefield',
        status: 'OPEN',
        category: 'TOWING',
        towingDistanceKm: 10,
        towingVehicleType: 'FLATBED',
        vehicleWeightKg: 1500,
        expiresAt: new Date(Date.now() + 60_000),
        customer: { userId: 'usr-cust' },
      });
      mockPrisma.providerProfile.findUnique.mockResolvedValue({
        providerType: 'TOWING',
        towingVehicleTypes: ['FLATBED'],
        maxVehicleWeightKg: 3000,
        towingBaseFee: 500,
        towingPerKmFee: 40,
      });

      const tx = setupTransaction('OPEN', {
        id: 'q-tow',
        provider: { verificationStatus: 'VERIFIED' },
      });

      await service.create('req-tow', 'prov-tow', {
        partsCost: 9999,
        labourCost: 9999,
        etaDescription: '30 min',
      } as any);

      const data = tx.quotation.create.mock.calls[0][0].data;
      expect(data.totalCost).toBe(900);
      expect(data.partsCost).toBe(0);
      expect(data.labourCost).toBe(900);
      expect(data.shippingCost).toBe(0);
    });

    it('rejects towing quotes when the equipment does not match', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-tow',
        title: 'Tow to Whitefield',
        status: 'OPEN',
        category: 'TOWING',
        towingDistanceKm: 10,
        towingVehicleType: 'MOTORCYCLE',
        expiresAt: new Date(Date.now() + 60_000),
        customer: { userId: 'usr-cust' },
      });
      mockPrisma.providerProfile.findUnique.mockResolvedValue({
        providerType: 'TOWING',
        towingVehicleTypes: ['FLATBED'],
        maxVehicleWeightKg: 3000,
        towingBaseFee: 500,
        towingPerKmFee: 40,
      });

      await expect(
        service.create('req-tow', 'prov-tow', {
          partsCost: 0,
          etaDescription: '30 min',
        } as any),
      ).rejects.toThrow(BadRequestException);

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('live tracking', () => {
    const provider = {
      sub: 'usr-prov',
      email: 'prov@example.com',
      role: 'PROVIDER',
      providerProfileId: 'prov-1',
    } as any;

    it('computes a server-side ETA and persists the provider location', async () => {
      mockPrisma.booking.findUnique.mockResolvedValue({
        id: 'bk-1',
        status: 'PROVIDER_EN_ROUTE',
        customerId: 'cust-1',
        providerId: 'prov-1',
        etaMinutes: null,
        quotation: {
          request: {
            id: 'req-1',
            category: 'REPAIR',
            latitude: 12.9716,
            longitude: 77.5946,
          },
        },
      });
      mockPrisma.booking.update.mockImplementation(({ data }: any) =>
        Promise.resolve({
          id: 'bk-1',
          status: 'PROVIDER_EN_ROUTE',
          providerLatitude: data.providerLatitude,
          providerLongitude: data.providerLongitude,
          providerLocationUpdatedAt: data.providerLocationUpdatedAt,
          etaMinutes: data.etaMinutes,
        }),
      );

      const result = await bookings.updateLocation('bk-1', provider, {
        latitude: 12.9352,
        longitude: 77.6245,
      });

      expect(mockPrisma.booking.update).toHaveBeenCalled();
      expect(result.etaMinutes).toBeGreaterThan(0);
      expect(result.providerLatitude).toBe(12.9352);
    });

    it('forbids non-assigned providers from sharing a location', async () => {
      mockPrisma.booking.findUnique.mockResolvedValue({
        id: 'bk-1',
        status: 'IN_PROGRESS',
        customerId: 'cust-1',
        providerId: 'prov-2',
        quotation: { request: { id: 'req-1' } },
      });

      await expect(
        bookings.updateLocation('bk-1', provider, {
          latitude: 12.9,
          longitude: 77.6,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(mockPrisma.booking.update).not.toHaveBeenCalled();
    });

    const tracked = (status: string, category: string) => ({
      id: 'bk-1', status, customerId: 'cust-1', providerId: 'prov-1', etaMinutes: 8,
      providerLatitude: 12.9, providerLongitude: 77.6, providerLocationUpdatedAt: new Date(),
      quotation: { request: { id: 'req-1', category, latitude: 12.97, longitude: 77.59 } },
    });
    const LIVE: [string, string, boolean][] = [
      ['PROVIDER_EN_ROUTE', 'REPAIR', true],
      ['PROVIDER_EN_ROUTE', 'ROADSIDE', true],
      ['IN_PROGRESS', 'TOWING', true],
      ['IN_PROGRESS', 'ROADSIDE', false],
      ['IN_PROGRESS', 'REPAIR', false],
      ['CONFIRMED', 'TOWING', false],
      ['COMPLETED', 'TOWING', false],
      ['CANCELLED', 'TOWING', false],
    ];

    it.each(LIVE)('%s %s: the position is taken and shown only while travelling (%s)', async (status, category, live) => {
      const booking = tracked(status, category);
      mockPrisma.booking.findUnique.mockResolvedValue(booking);
      mockPrisma.booking.update.mockResolvedValue(booking);
      const customer = { sub: 'u', role: 'CUSTOMER', customerProfileId: 'cust-1' } as any;

      const seen = await bookings.getTracking('bk-1', customer);
      expect([seen.providerLatitude, seen.providerLongitude, seen.etaMinutes]).toEqual(live ? [12.9, 77.6, 8] : [null, null, null]);

      const sent = serializeBooking(booking, 'CUSTOMER');
      expect([sent.providerLatitude, sent.providerLongitude, sent.etaMinutes]).toEqual(live ? [12.9, 77.6, 8] : [null, null, null]);
      expect(serializeBooking(booking, 'ADMIN').providerLatitude).toBe(12.9);

      const send = bookings.updateLocation('bk-1', provider, { latitude: 12.9, longitude: 77.6 });
      if (live) await expect(send).resolves.toBeTruthy();
      else await expect(send).rejects.toThrow(BadRequestException); // 400 also stops the sharing phone
    });

    it('blocks unrelated users from reading booking tracking', async () => {
      mockPrisma.booking.findUnique.mockResolvedValue({
        id: 'bk-1',
        status: 'IN_PROGRESS',
        customerId: 'cust-1',
        providerId: 'prov-1',
        providerLatitude: 12.9,
        providerLongitude: 77.6,
        providerLocationUpdatedAt: new Date(),
        etaMinutes: 8,
      });

      await expect(bookings.getTracking('bk-1', intruder)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });
});

describe('BookingsService.getBookings: active jobs', () => {
  it('active=true returns every job still moving for this provider, however old', async () => {
    const prisma: any = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      booking: { findMany: jest.fn().mockResolvedValue([]) },
      providerProfile: { findUnique: jest.fn().mockResolvedValue({ verificationStatus: 'VERIFIED' }) },
    };
    const service = new BookingsService(prisma, { sendPushNotification: jest.fn() } as any);
    await service.getBookings({ sub: 'u', role: 'PROVIDER', providerProfileId: 'prov-1' } as any, undefined, 50, undefined, true);
    expect(prisma.booking.findMany.mock.calls[0][0].where).toMatchObject({
      providerId: 'prov-1',
      status: { in: ['CONFIRMED', 'PROVIDER_EN_ROUTE', 'IN_PROGRESS'] },
    });
  });
});

describe('QuotationsService.updateQuotation (BUG-13)', () => {
  const provider = { sub: 'usr-p', role: 'PROVIDER', providerProfileId: 'prov-1' } as any;
  const pendingQuote = {
    id: 'q-1',
    providerId: 'prov-1',
    status: 'PENDING',
    partsCost: 0,
    labourCost: 1000,
    shippingCost: 0,
    request: { status: 'QUOTES_RECEIVED', category: 'REPAIR', quotesUntil: new Date(Date.now() + 3_600_000), expiresAt: new Date(Date.now() + 86_400_000), customer: { userId: 'usr-c' } },
    provider: { userId: 'usr-p' },
  };
  const build = (updateCount: number) => {
    const prisma: any = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      // Audit #20: the edit runs in a transaction with the pair's block check (no block here).
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      $executeRaw: jest.fn().mockResolvedValue(1),
      userBlock: { findFirst: jest.fn().mockResolvedValue(null) },
      quotation: {
        findUnique: jest.fn().mockResolvedValue(pendingQuote),
        updateMany: jest.fn().mockResolvedValue({ count: updateCount }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ ...pendingQuote, labourCost: 1500 }),
        update: jest.fn(),
      },
      providerProfile: { findUnique: jest.fn().mockResolvedValue({ verificationStatus: 'VERIFIED', deletedAt: null, providerType: 'MECHANIC' }) },
    };
    return { prisma, service: new QuotationsService(prisma, { sendPushNotification: jest.fn() } as any) };
  };

  it('saves only while the quote is still pending (one compare-and-set step)', async () => {
    const { prisma, service } = build(1);
    await service.updateQuotation('q-1', provider, { labourCost: 1500 } as any);
    expect(prisma.quotation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'q-1', status: 'PENDING' } }),
    );
    expect(prisma.quotation.update).not.toHaveBeenCalled();
  });

  it('refuses the edit when the quote was accepted in the meantime, changing nothing', async () => {
    const { service } = build(0);
    await expect(service.updateQuotation('q-1', provider, { labourCost: 1500 } as any)).rejects.toThrow(
      'can no longer be edited',
    );
  });
});
