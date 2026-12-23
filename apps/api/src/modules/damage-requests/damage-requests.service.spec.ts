import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DamageRequestsService, providerTypesFor } from './damage-requests.service';
import { OutboxService } from '../notifications/outbox.service';

describe('DamageRequestsService', () => {
  let service: DamageRequestsService;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      serviceRequest: {
        create: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn(),
      },
      vehicle: {
        findFirst: jest.fn().mockResolvedValue({ id: 'veh-1' }),
        create: jest.fn(),
      },
      uploadedObject: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ key: 'damage-requests/cust-1/1700000000000_ab12cd34.jpg' }]),
      },
      providerProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      quotation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $transaction: jest.fn((arg: unknown) => (Array.isArray(arg) ? Promise.all(arg) : (arg as (tx: unknown) => unknown)(mockPrisma))),
      $queryRaw: jest.fn(),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };

    service = new DamageRequestsService(mockPrisma, { enqueue: jest.fn().mockResolvedValue("evt"), enqueueMany: jest.fn(async (_tx: unknown, _t: string, p: unknown[]) => p.length) } as any);
  });

  describe('create', () => {
    it('creates request and normalizes media records', async () => {
      mockPrisma.serviceRequest.create.mockResolvedValue({ id: 'req-1', title: 'Bumper repair' });
      mockPrisma.requestMedia = {
        createManyAndReturn: jest.fn(async ({ data }: { data: object[] }) => data.map((d, i) => ({ id: `m-${i}`, ...d }))),
      };
      mockPrisma.vehicle.findFirst.mockResolvedValue({ id: 'veh-1', make: 'Hyundai' });

      const result = await service.create('cust-1', {
        vehicleId: 'veh-1',
        title: 'Bumper repair',
        description: 'Cracked bumper description',
        address: 'MG Road, Bengaluru, Karnataka',
        latitude: 12.9716,
        longitude: 77.5946,
        damagePhotos: ['damage-requests/cust-1/1700000000000_ab12cd34.jpg'],
      } as any);

      expect(mockPrisma.serviceRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ customerId: 'cust-1', vehicleId: 'veh-1' }),
      });
      // All photos in one insert, keys only (URLs are signed when read).
      expect(mockPrisma.requestMedia.createManyAndReturn).toHaveBeenCalledWith({
        data: [{ requestId: 'req-1', url: 'damage-requests/cust-1/1700000000000_ab12cd34.jpg', fileType: 'image/jpeg' }],
      });

      expect(result.damagePhotos).toEqual(['damage-requests/cust-1/1700000000000_ab12cd34.jpg']);
      expect(result.vehicle).toMatchObject({ id: 'veh-1', make: 'Hyundai' });
      expect(result.quotationsCount).toBe(0);
    });

    it('pings matching garages near the customer and opens quotes for 24 hours', async () => {
      // The real outbox writer, so the test counts actual INSERT statements.
      mockPrisma.outboxEvent = { createMany: jest.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })) };
      const outbox = new OutboxService(mockPrisma);
      jest.spyOn(outbox, 'enqueueMany');
      service = new DamageRequestsService(mockPrisma, outbox);
      mockPrisma.serviceRequest.create.mockResolvedValue({
        id: 'req-1',
        title: 'Front bumper dent',
        category: 'REPAIR',
        isBroadcast: true,
        latitude: 12.9716,
        longitude: 77.5946,
        towingVehicleType: null,
        vehicleWeightKg: null,
        media: [],
      });
      mockPrisma.$queryRaw.mockResolvedValue([
        { providerId: 'p-1', userId: 'usr-garage', distanceKm: 3.24 },
        { providerId: 'p-2', userId: 'usr-poster', distanceKm: 0.4 }, // the customer is also a garage
        { providerId: 'p-3', userId: 'usr-garage-2', distanceKm: 0.6 },
        { providerId: 'p-1', userId: 'usr-garage', distanceKm: 3.24 }, // repeated row: pinged once
      ]);

      const before = Date.now();
      const result = await service.create(
        'cust-1',
        {
          title: 'Front bumper dent',
          description: 'Dent on the front bumper',
          address: 'MG Road, Bengaluru',
          latitude: 12.9716,
          longitude: 77.5946,
          category: 'REPAIR',
        } as any,
        'usr-poster',
      );

      const data = mockPrisma.serviceRequest.create.mock.calls[0][0].data;
      expect(data.quotesUntil.getTime()).toBeGreaterThanOrEqual(before + 24 * 3_600_000 - 1000);
      expect(data.quotesUntil.getTime()).toBeLessThan(data.expiresAt.getTime());
      // ONE insert for every recipient, not one per provider.
      expect(mockPrisma.outboxEvent.createMany).toHaveBeenCalledTimes(1);
      const rows = mockPrisma.outboxEvent.createMany.mock.calls[0][0].data;
      expect(rows).toEqual([
        {
          type: 'request.new',
          channel: 'expo-push',
          maxAttempts: 5,
          payload: {
            userId: 'usr-garage',
            title: 'New repair request near you',
            body: 'Front bumper dent, 3.2 km away. Send your price and time.',
            data: { type: 'new_request', requestId: 'req-1', audience: 'provider' },
          },
        },
        expect.objectContaining({
          payload: expect.objectContaining({ userId: 'usr-garage-2', body: 'Front bumper dent, under 1 km away. Send your price and time.' }),
        }),
      ]);
      expect(result.notifiedProviders).toBe(2); // the poster's own garage is not counted
    });

    it('maps each category to the provider types that serve it', () => {
      expect(providerTypesFor('REPAIR').sort()).toEqual(['AUTHORIZED_CENTER', 'GARAGE', 'MECHANIC']);
      expect(providerTypesFor('SPARE_PART')).toEqual(['PARTS_DEALER']);
      expect(providerTypesFor('TOWING')).toEqual(['TOWING']);
      expect(providerTypesFor('DETAILING').sort()).toEqual(['DETAILING_STUDIO', 'GARAGE']);
    });

    it('H4: rejects signed URLs, foreign keys and un-finalized keys with 400', async () => {
      const base = {
        vehicleId: 'veh-1',
        title: 'x',
        description: 'long enough description',
        address: 'MG Road, Bengaluru',
        latitude: 12.9,
        longitude: 77.5,
      };
      const bad = [
        'https://evil.example.com/a.jpg',
        'https://b.s3.ap-south-1.amazonaws.com/damage-requests/cust-1/1700000000000_ab12cd34.jpg?X-Amz-Signature=abc',
        'damage-requests/someone-else/1700000000000_ab12cd34.jpg',
        'avatars/cust-1/1700000000000_ab12cd34.jpg', // wrong folder for damage photos
        'damage-requests/cust-1/../other/x.jpg',
      ];
      for (const value of bad) {
        await expect(
          service.create('cust-1', { ...base, damagePhotos: [value] } as any),
        ).rejects.toThrow(/Media must be a key/);
      }

      // Well-formed and owned, but never finalized (no uploaded_objects row).
      mockPrisma.uploadedObject.findMany.mockResolvedValueOnce([]);
      await expect(
        service.create('cust-1', {
          ...base,
          damagePhotos: ['damage-requests/cust-1/1700000000000_deadbeef.jpg'],
        } as any),
      ).rejects.toThrow(/not been finalized|not uploaded/);

      expect(mockPrisma.serviceRequest.create).not.toHaveBeenCalled();
    });

    it('C4: without a saved vehicle it creates NO placeholder vehicle and keeps the typed details', async () => {
      mockPrisma.serviceRequest.create.mockResolvedValue({
        id: 'req-2',
        media: [],
        vehicle: null,
        vehicleMake: 'Maruti',
        vehicleModel: 'Swift',
        vehicleYear: 2021,
      });

      const result: any = await service.create('cust-1', {
        vehicleMake: ' Maruti ',
        vehicleModel: 'Swift',
        vehicleYear: 2021,
        title: 'Bumper repair',
        description: 'Cracked bumper description',
        address: 'MG Road, Bengaluru, Karnataka',
        latitude: 12.9716,
        longitude: 77.5946,
      } as any);

      expect(mockPrisma.vehicle.create).not.toHaveBeenCalled();
      expect(mockPrisma.vehicle.findFirst).not.toHaveBeenCalled();
      const data = mockPrisma.serviceRequest.create.mock.calls[0][0].data;
      expect(data.vehicleId).toBeUndefined();
      expect(data).toMatchObject({ vehicleMake: 'Maruti', vehicleModel: 'Swift', vehicleYear: 2021 });
      // Serializer exposes make/model from the request's own columns.
      expect(result.vehicle).toMatchObject({ make: 'Maruti', model: 'Swift', year: 2021 });
    });

    it('C4: with a saved vehicle the free-form columns stay empty', async () => {
      mockPrisma.serviceRequest.create.mockResolvedValue({ id: 'req-3', media: [], vehicle: { id: 'veh-1', make: 'Honda', model: 'City', year: 2019 } });

      await service.create('cust-1', {
        vehicleId: 'veh-1',
        vehicleMake: 'Ignored',
        title: 'Bumper repair',
        description: 'Cracked bumper description',
        address: 'MG Road, Bengaluru, Karnataka',
        latitude: 12.9716,
        longitude: 77.5946,
      } as any);

      const data = mockPrisma.serviceRequest.create.mock.calls[0][0].data;
      expect(data.vehicleId).toBe('veh-1');
      expect(data.vehicleMake).toBeUndefined();
    });

    it('tags roadside requests with the flat-rate estimate for their kind', async () => {
      const mockCreated = {
        id: 'req-rs',
        title: 'Battery dead',
        media: [],
        vehicle: { id: 'veh-1' },
      };
      mockPrisma.serviceRequest.create.mockResolvedValue(mockCreated);

      await service.create('cust-1', {
        vehicleId: 'veh-1',
        title: 'Battery dead',
        description: 'Battery not starting in basement',
        address: 'MG Road, Bengaluru',
        latitude: 12.9716,
        longitude: 77.5946,
        category: 'ROADSIDE',
        roadsideKind: 'BATTERY',
        urgency: 'URGENT',
        isBroadcast: true,
      } as any);

      expect(mockPrisma.serviceRequest.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            category: 'ROADSIDE',
            roadsideKind: 'BATTERY',
            estimatedFare: 299,
          }),
        }),
      );
    });

    it('never sets roadside fields on towing requests', async () => {
      const mockCreated = {
        id: 'req-tow',
        title: 'Tow needed',
        media: [],
        vehicle: { id: 'veh-1' },
      };
      mockPrisma.serviceRequest.create.mockResolvedValue(mockCreated);

      await service.create('cust-1', {
        vehicleId: 'veh-1',
        title: 'Tow needed',
        description: 'Car stuck on highway, needs flatbed',
        address: 'NH48, Bengaluru',
        latitude: 12.9716,
        longitude: 77.5946,
        category: 'TOWING',
        fulfillmentType: 'TOW_TO_GARAGE',
        dropoffAddress: 'Workshop 2nd Cross',
        dropoffLatitude: 12.98,
        dropoffLongitude: 77.6,
        towingVehicleType: 'FLATBED',
        urgency: 'URGENT',
        isBroadcast: true,
      } as any);

      const data = mockPrisma.serviceRequest.create.mock.calls[0][0].data;
      expect(data.roadsideKind).toBeUndefined();
      expect(data.estimatedFare).toBeUndefined();
      expect(data.dropoffAddress).toBe('Workshop 2nd Cross');
    });

    it('passes the towing category through without remapping', async () => {
      mockPrisma.serviceRequest.create.mockResolvedValue({
        id: 'req-tow-1',
        media: [],
        vehicle: { id: 'veh-1' },
      });

      await service.create('cust-1', {
        vehicleId: 'veh-1',
        category: 'TOWING',
        title: 'Vehicle towing required',
        description: 'Breakdown on Outer Ring Road, tow to Indiranagar.',
        address: 'Outer Ring Road, Bengaluru',
        latitude: 12.9716,
        longitude: 77.5946,
        urgency: 'EMERGENCY',
        fulfillmentType: 'TOW_TO_GARAGE',
        damagePhotos: [],
      } as any);

      expect(mockPrisma.serviceRequest.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            category: 'TOWING',
            fulfillmentType: 'TOW_TO_GARAGE',
          }),
        }),
      );
    });

    it('computes a distance-based fare and persists dropoff for towing', async () => {
      mockPrisma.serviceRequest.create.mockResolvedValue({
        id: 'req-tow-2',
        media: [],
        vehicle: { id: 'veh-1' },
      });

      await service.create('cust-1', {
        vehicleId: 'veh-1',
        category: 'TOWING',
        title: 'Vehicle towing required',
        description: 'Tow from Indiranagar to Whitefield.',
        address: 'Indiranagar, Bengaluru',
        latitude: 12.9716,
        longitude: 77.5946,
        dropoffAddress: 'Whitefield, Bengaluru',
        dropoffLatitude: 12.9698,
        dropoffLongitude: 77.7499,
        towingVehicleType: 'FLATBED',
        vehicleWeightKg: 1800,
        damagePhotos: [],
      } as any);

      const data = mockPrisma.serviceRequest.create.mock.calls[0][0].data;
      expect(data.dropoffAddress).toBe('Whitefield, Bengaluru');
      expect(data.towingVehicleType).toBe('FLATBED');
      expect(data.vehicleWeightKg).toBe(1800);
      expect(data.towingDistanceKm).toBeGreaterThan(0);
      expect(data.towingEstimatedFare).toBeGreaterThanOrEqual(500);
      // The drop-off map point is computed by the database from these two columns.
      expect(data.dropoffLatitude).toBe(12.9698);
      expect(data.dropoffLongitude).toBe(77.7499);
    });
  });

  describe('getBroadcastFeed', () => {
    it('masks addresses and limits to max 50 items', async () => {
      const mockRequests = [
        {
          id: 'req-1',
          title: 'Engine Check',
          address: 'Flat 402, Sunset Heights, Indiranagar, Bengaluru',
          media: [{ url: 'https://img.com/1.jpg' }],
          customer: { id: 'c-1', firstName: 'Rohan', lastName: 'Sharma' },
          quotations: [],
        },
      ];

      mockPrisma.serviceRequest.findMany.mockResolvedValue(mockRequests);

      const result = await service.getBroadcastFeed({ limit: 100 });

      expect(mockPrisma.serviceRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 50, // Clamped to 50
        }),
      );

      expect(result.items[0].address).toBe('Indiranagar, Bengaluru');
      expect(result.items[0].damagePhotos).toEqual(['https://img.com/1.jpg']);
    });

    it('BUG-11: masks the tow drop-off address too, not only the pickup', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([
        {
          id: 'req-tow',
          title: 'Tow to garage',
          address: 'Flat 9, Road 12, Banjara Hills, Hyderabad',
          dropoffAddress: 'Plot 44, Cyber Towers, HITEC City, Hyderabad',
          distanceKm: 4,
        },
      ]);
      const result = await service.getBroadcastFeed({ providerLat: 17.41, providerLng: 78.43 });
      expect(result.items[0].address).toBe('Banjara Hills, Hyderabad');
      expect(result.items[0].dropoffAddress).toBe('HITEC City, Hyderabad');
    });

    it('uses PostGIS query when provider coordinates are provided', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([
        {
          id: 'req-geo-1',
          title: 'Brake pad replacement',
          address: 'Koramangala, Bengaluru',
          distanceKm: 3.45,
        },
      ]);

      const result = await service.getBroadcastFeed({
        providerLat: 12.9352,
        providerLng: 77.6245,
        radiusKm: 10,
        category: 'MAINTENANCE',
      });

      expect(mockPrisma.$queryRaw).toHaveBeenCalled();
      expect(result.items[0].distanceKm).toBe(3.45);
      // Planned for the real location each time (no generic plan), in the same transaction.
      expect(mockPrisma.$executeRaw.mock.calls[0][0].join('')).toContain('SET LOCAL plan_cache_mode = force_custom_plan');
      expect(mockPrisma.$transaction).toHaveBeenCalledWith([expect.anything(), expect.anything()]);
    });

    it('filters the feed by provider type and towing capability', async () => {
      mockPrisma.providerProfile.findUnique.mockResolvedValue({
        providerType: 'TOWING',
        towingVehicleTypes: ['FLATBED'],
        maxVehicleWeightKg: 3500,
        user: { isDemo: false },
      });
      mockPrisma.serviceRequest.findMany.mockResolvedValue([]);

      await service.getBroadcastFeed({ providerId: 'prov-tow' });

      const where = mockPrisma.serviceRequest.findMany.mock.calls[0][0].where;
      // Audit #21: a real business only sees real customers' requests.
      expect(where.customer).toEqual({ user: { isDemo: false } });
      expect(where.category).toEqual({ in: ['TOWING'] });
      expect(where.OR).toEqual(
        expect.arrayContaining([
          { towingVehicleType: null },
          { towingVehicleType: 'ANY' },
          { towingVehicleType: { in: ['FLATBED'] } },
        ]),
      );
      expect(where.AND).toEqual([
        { OR: [{ quotesUntil: null }, { quotesUntil: { gt: expect.any(Date) } }] },
        {
          OR: [
            { vehicleWeightKg: null },
            { vehicleWeightKg: { lte: 3500 } },
          ],
        },
      ]);
    });

    it('returns an empty feed when the category does not match the provider type', async () => {
      mockPrisma.providerProfile.findUnique.mockResolvedValue({
        providerType: 'PARTS_DEALER',
        towingVehicleTypes: [],
        maxVehicleWeightKg: null,
      });

      const result = await service.getBroadcastFeed({
        providerId: 'prov-parts',
        category: 'TOWING',
      });

      expect(result).toEqual({ items: [], nextCursor: null });
      expect(mockPrisma.serviceRequest.findMany).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('throws NotFoundException if request does not exist', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('invalid-id', { role: 'CUSTOMER', sub: 'usr-1' } as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('masks customer phone and exact address for browsing providers', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        customerId: 'cust-1',
        category: 'REPAIR',
        status: 'OPEN',
        isBroadcast: true,
        expiresAt: new Date(Date.now() + 86_400_000),
        address: '123 Tech Park, Whitefield, Bengaluru',
        customer: {
          id: 'cust-1',
          firstName: 'Ananya',
          lastName: 'Reddy',
          avatarUrl: null,
          user: { phone: '+919876543210', email: 'ananya@example.com' },
        },
        quotations: [],
      });

      const providerUser = {
        role: 'PROVIDER',
        sub: 'usr-prov',
        providerProfileId: 'prov-1',
      };

      mockPrisma.providerProfile.findUnique.mockResolvedValue({
        providerType: 'MECHANIC',
        verificationStatus: 'VERIFIED',
      });

      const result = await service.findOne('req-1', providerUser as any);

      // Same area as the feed shows (last two parts), never the street.
      expect(result.address).toBe('Whitefield, Bengaluru');
      expect((result.customer as any).user).toBeUndefined();
    });

    it('BUG-10: another garage can still open a request after the first quote, until quoting closes', async () => {
      const base = {
        id: 'req-q',
        customerId: 'cust-1',
        category: 'REPAIR',
        status: 'QUOTES_RECEIVED',
        isBroadcast: true,
        address: 'Road 1, Kukatpally, Hyderabad',
        customer: { id: 'cust-1', firstName: 'A', lastName: 'B', avatarUrl: null, user: {} },
        media: [],
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
        quotations: [{ id: 'q-1', providerId: 'prov-first', provider: null }],
      };
      mockPrisma.providerProfile.findUnique.mockResolvedValue({ providerType: 'MECHANIC', verificationStatus: 'VERIFIED' });
      const secondGarage = { role: 'PROVIDER', sub: 'usr-2', providerProfileId: 'prov-second' } as any;

      mockPrisma.serviceRequest.findUnique.mockResolvedValue({ ...base, quotesUntil: new Date(Date.now() + 3_600_000) });
      await expect(service.findOne('req-q', secondGarage)).resolves.toMatchObject({ id: 'req-q' });

      mockPrisma.serviceRequest.findUnique.mockResolvedValue({ ...base, quotesUntil: new Date(Date.now() - 1000) });
      await expect(service.findOne('req-q', secondGarage)).rejects.toThrow('not found');
    });

    it('returns the photos as damagePhotos to the customer and to a browsing provider', async () => {
      const request = {
        id: 'req-1',
        customerId: 'cust-1',
        category: 'REPAIR',
        status: 'OPEN',
        isBroadcast: true,
        expiresAt: new Date(Date.now() + 86_400_000),
        address: 'Road 1, Kukatpally, Hyderabad',
        customer: { id: 'cust-1', firstName: 'A', lastName: 'B', avatarUrl: null, user: {} },
        media: [{ url: 'damage-requests/usr-1/a.jpg', fileType: 'image/jpeg' }],
        quotations: [],
      };
      mockPrisma.serviceRequest.findUnique.mockResolvedValue(request);
      mockPrisma.providerProfile.findUnique.mockResolvedValue({ providerType: 'MECHANIC', verificationStatus: 'VERIFIED' });

      const asProvider = await service.findOne('req-1', { role: 'PROVIDER', sub: 'usr-prov', providerProfileId: 'prov-1' } as any);
      const asOwner = await service.findOne('req-1', { role: 'CUSTOMER', sub: 'usr-1', customerProfileId: 'cust-1' } as any);

      expect(asProvider.damagePhotos).toEqual(['damage-requests/usr-1/a.jpg']);
      expect(asOwner.damagePhotos).toEqual(['damage-requests/usr-1/a.jpg']);
    });
  });
});

describe('DamageRequestsService authorization regressions', () => {
  let service: DamageRequestsService;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      serviceRequest: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn(),
      },
      quotation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $transaction: jest.fn((arg: unknown) => (Array.isArray(arg) ? Promise.all(arg) : (arg as (tx: unknown) => unknown)(mockPrisma))),
      vehicle: {
        findFirst: jest.fn().mockResolvedValue({ id: 'veh-1' }),
      },
      providerProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      $queryRaw: jest.fn(),
    };
    service = new DamageRequestsService(mockPrisma, { enqueue: jest.fn().mockResolvedValue("evt"), enqueueMany: jest.fn(async (_tx: unknown, _t: string, p: unknown[]) => p.length) } as any);
  });

  const providerUser = {
    sub: 'usr-prov',
    email: 'prov@example.com',
    role: 'PROVIDER',
    providerProfileId: 'prov-1',
  };

  it('C2: feed shows OPEN and QUOTES_RECEIVED requests the provider has not quoted yet', async () => {
    mockPrisma.serviceRequest.findMany.mockResolvedValue([]);

    await service.getBroadcastFeed({ providerId: 'prov-1' });

    const where = mockPrisma.serviceRequest.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ['OPEN', 'QUOTES_RECEIVED'] });
    expect(where.quotations).toEqual({ none: { providerId: 'prov-1' } });
  });

  it('hides competitors quotations from a provider request detail', async () => {
    mockPrisma.serviceRequest.findUnique.mockResolvedValue({
      id: 'req-1',
      customerId: 'cust-1',
      category: 'REPAIR',
      address: '1 Main Road, Whitefield, Bengaluru',
      customer: { id: 'cust-1', firstName: 'A', lastName: 'B', avatarUrl: null },
      quotations: [
        { id: 'q-own', providerId: 'prov-1', status: 'PENDING', booking: null },
        { id: 'q-rival', providerId: 'prov-2', status: 'PENDING', booking: null },
      ],
    });

    mockPrisma.providerProfile.findUnique.mockResolvedValue({
      providerType: 'MECHANIC',
      verificationStatus: 'VERIFIED',
    });

    const result = await service.findOne('req-1', providerUser as any);

    expect(result.quotations).toHaveLength(1);
    expect(result.quotations[0].id).toBe('q-own');
  });

  it('allows the owning customer to see every quotation', async () => {
    mockPrisma.serviceRequest.findUnique.mockResolvedValue({
      id: 'req-1',
      customerId: 'cust-1',
      category: 'REPAIR',
      address: '1 Main Road, Whitefield, Bengaluru',
      customer: { id: 'cust-1', firstName: 'A', lastName: 'B', avatarUrl: null },
      quotations: [
        { id: 'q-1', providerId: 'prov-1', status: 'PENDING', booking: null },
        { id: 'q-2', providerId: 'prov-2', status: 'PENDING', booking: null },
      ],
    });

    const result = await service.findOne('req-1', {
      sub: 'usr-cust',
      email: 'c@example.com',
      role: 'CUSTOMER',
      customerProfileId: 'cust-1',
    } as any);

    expect(result.quotations).toHaveLength(2);
  });

  it('rejects a customer reading another customers request', async () => {
    mockPrisma.serviceRequest.findUnique.mockResolvedValue({
      id: 'req-1',
      customerId: 'cust-1',
      category: 'REPAIR',
      address: '1 Main Road, Whitefield, Bengaluru',
      customer: { id: 'cust-1', firstName: 'A', lastName: 'B', avatarUrl: null },
      quotations: [],
    });

    await expect(
      service.findOne('req-1', {
        sub: 'usr-x',
        email: 'x@example.com',
        role: 'CUSTOMER',
        customerProfileId: 'cust-999',
      } as any),
    ).rejects.toThrow(ForbiddenException);
  });

  it('returns only the calling customers own requests from findMine', async () => {
    mockPrisma.serviceRequest.findMany.mockResolvedValue([]);

    await service.findMine(
      {
        sub: 'usr-cust',
        email: 'c@example.com',
        role: 'CUSTOMER',
        customerProfileId: 'cust-1',
      } as any,
      undefined,
      10,
    );

    expect(mockPrisma.serviceRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { customerId: 'cust-1' } }),
    );
  });

  it('does not query when a provider has no customer profile', async () => {
    const result = await service.findMine(providerUser as any);

    expect(result).toEqual({ items: [], nextCursor: null });
    expect(mockPrisma.serviceRequest.findMany).not.toHaveBeenCalled();
  });

  it('forbids a provider from opening a request outside its category', async () => {
    mockPrisma.serviceRequest.findUnique.mockResolvedValue({
      id: 'req-tow',
      customerId: 'cust-1',
      category: 'TOWING',
      address: '1 Main Road, Whitefield, Bengaluru',
      customer: { id: 'cust-1', firstName: 'A', lastName: 'B', avatarUrl: null },
      quotations: [],
    });
    mockPrisma.providerProfile.findUnique.mockResolvedValue({
      providerType: 'MECHANIC',
    });

    await expect(
      service.findOne('req-tow', providerUser as any),
    ).rejects.toThrow(ForbiddenException);
  });

  describe('cancel (M2 – compare-and-set)', () => {
    const owner = { sub: 'u1', role: 'CUSTOMER', customerProfileId: 'cust-1' } as any;
    const openRequest = { id: 'req-1', customerId: 'cust-1', status: 'OPEN' };

    it('cancels only a request that is still in the status it was validated in, and withdraws quotes', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue(openRequest);
      mockPrisma.serviceRequest.findUniqueOrThrow.mockResolvedValue({ ...openRequest, status: 'CANCELLED', media: [] });

      const result: any = await service.cancel('req-1', owner);

      expect(mockPrisma.serviceRequest.updateMany).toHaveBeenCalledWith({
        where: { id: 'req-1', status: 'OPEN' },
        data: { status: 'CANCELLED' },
      });
      expect(mockPrisma.quotation.updateMany).toHaveBeenCalledWith({
        where: { requestId: 'req-1', status: 'PENDING' },
        data: { status: 'WITHDRAWN' },
      });
      expect(result.status).toBe('CANCELLED');
    });

    it('if the request was accepted meanwhile (0 rows) it is a 409 and quotes are untouched', async () => {
      mockPrisma.serviceRequest.findUnique.mockResolvedValue(openRequest);
      mockPrisma.serviceRequest.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.cancel('req-1', owner)).rejects.toMatchObject({
        status: 409,
        message: 'Request changed, refresh and try again',
      });
      expect(mockPrisma.quotation.updateMany).not.toHaveBeenCalled();
    });
  });

  it('one address rule for the feed and the request page: area only, never the street', () => {
    const mask = (a: string) => (service as unknown as { maskAddress: (x: string) => string }).maskAddress(a);
    expect(mask('Unnamed Road 501401, Medchal, 501401, India')).toBe('501401, India');
    expect(mask('Flat 9, Road 12, Banjara Hills, Hyderabad')).toBe('Banjara Hills, Hyderabad');
    expect(mask('12 MG Road, Bengaluru')).toBe('Bengaluru'); // two parts: never both
    expect(mask('Bengaluru')).toBe('Location shared after acceptance');
    expect(mask('')).toBe('Location shared after acceptance');
  });
});
