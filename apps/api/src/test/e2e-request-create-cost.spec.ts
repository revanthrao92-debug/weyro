/**
 * What one new request costs the database: the SQL statements create() runs (counted from
 * Prisma's own query log on a real database) and the response it returns.
 * Excluded from `npm test`; run via `npm run test:e2e -w @weyro/api`.
 */
import { parseRef } from '@weyro/api-contracts';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DamageRequestsService } from '../modules/damage-requests/damage-requests.service';
import { OutboxService } from '../modules/notifications/outbox.service';

describe('Request creation cost (real database)', () => {
  const suffix = `${Date.now()}`.slice(-7);
  let prisma: PrismaService;
  let counted: PrismaClient;
  let statements: string[] = [];
  let customerUserId: string;
  let customerProfileId: string;
  let vehicleId: string;
  const providerUserIds: string[] = [];
  const keys = ['', ''];
  let requestId = '';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    counted = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] });
    (counted as unknown as { $on: (e: 'query', cb: (q: { query: string }) => void) => void }).$on('query', (q) =>
      statements.push(q.query),
    );

    const customer = await prisma.user.create({
      data: {
        email: `e2e-cost-${suffix}@example.com`,
        phone: `+9175${suffix.padStart(8, '0')}`,
        passwordHash: 'not-a-real-hash',
        role: 'CUSTOMER',
        customerProfile: { create: { firstName: 'Cost', lastName: 'Test' } },
      },
      include: { customerProfile: true },
    });
    customerUserId = customer.id;
    customerProfileId = customer.customerProfile!.id;
    vehicleId = (
      await prisma.vehicle.create({
        data: { customerId: customerProfileId, make: 'Hyundai', model: 'Creta', year: 2022, registrationNumber: `COST${suffix}` },
      })
    ).id;
    for (const i of [0, 1]) {
      keys[i] = `damage-requests/${customerUserId}/1700000000000_cost${i}${suffix}.jpg`;
      await prisma.uploadedObject.create({ data: { ownerId: customerUserId, key: keys[i] } });
    }
    // Five verified garages around the customer: the fan-out must not cost one statement each.
    for (let i = 0; i < 5; i++) {
      const u = await prisma.user.create({
        data: {
          email: `e2e-cost-g${i}-${suffix}@example.com`,
          phone: `+9176${i}${suffix.padStart(7, '0').slice(-7)}`,
          passwordHash: 'not-a-real-hash',
          role: 'PROVIDER',
          providerProfile: {
            create: {
              businessName: `Cost garage ${i}`,
              providerType: 'GARAGE',
              description: '',
              phone: `+9176${i}${suffix.padStart(7, '0').slice(-7)}`,
              address: 'Pune',
              latitude: 18.52 + i * 0.001,
              longitude: 73.85,
              verificationStatus: 'VERIFIED',
            },
          },
        },
      });
      providerUserIds.push(u.id);
    }
  });

  afterAll(async () => {
    await prisma.outboxEvent
      .deleteMany({ where: { type: 'request.new', payload: { path: ['data', 'requestId'], equals: requestId } } })
      .catch(() => undefined);
    await prisma.serviceRequest.deleteMany({ where: { customerId: customerProfileId } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: [customerUserId, ...providerUserIds] } } }).catch(() => undefined);
    await counted.$disconnect();
    await prisma.$disconnect();
  });

  it('creates a request with photos and a saved car in a few statements, pinging every garage', async () => {
    const service = new DamageRequestsService(counted as unknown as PrismaService, new OutboxService(counted as unknown as PrismaService));
    statements = [];
    const res = await service.create(
      customerProfileId,
      {
        vehicleId,
        category: 'REPAIR',
        title: 'Cost check',
        description: 'Dent on the rear door that needs pulling out',
        address: 'Pune',
        latitude: 18.52,
        longitude: 73.85,
        urgency: 'NORMAL',
        mediaUrls: keys,
      } as never,
      customerUserId,
    );
    requestId = res.id;
    const sql = statements.filter((s) => !/^(BEGIN|COMMIT|DEALLOCATE)/i.test(s.trim()));
    const show = sql.map((s) => s.trim().slice(0, 60)).join('\n');
    // Upload check, vehicle check, request insert, ONE media insert, recipients, ONE outbox insert.
    // It was 10 (re-reading request, media, vehicle and quotes) and +1 per garage before batching.
    expect({ count: sql.length, show }).toEqual({ count: 6, show: expect.any(String) });
    expect(sql.filter((s) => /INSERT INTO "public"."outbox_events"/.test(s))).toHaveLength(1);
    expect(sql.filter((s) => /INSERT INTO "public"."request_media"/.test(s))).toHaveLength(1);

    // Same response as before: the trigger-made reference, photos, the saved car, no quotes yet.
    expect(parseRef(res.ref)).toBeTruthy();
    expect(res.notifiedProviders).toBe(5);
    expect(res.damagePhotos).toEqual(keys);
    expect(res.media.map((m: { url: string }) => m.url)).toEqual(keys);
    expect(Object.keys(res.media[0]).sort()).toEqual(['createdAt', 'deletedAt', 'fileType', 'id', 'requestId', 'url']);
    expect(res.vehicle).toMatchObject({ id: vehicleId, make: 'Hyundai', model: 'Creta', year: 2022 });
    expect(res.quotations).toEqual([]);
    expect(res.quotationsCount).toBe(0);
    const stored = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: res.id }, include: { media: true } });
    expect(stored.ref).toBe(res.ref);
    expect(stored.media).toHaveLength(2);
    expect(await prisma.outboxEvent.count({ where: { type: 'request.new', payload: { path: ['data', 'requestId'], equals: res.id } } })).toBe(5);
  });
});
