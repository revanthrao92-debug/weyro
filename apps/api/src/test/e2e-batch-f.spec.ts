/**
 * Batch F (2026-12-23): launch small bugs. Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string };

describe('Batch F launch bugs (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];

  const register = async (role: 'CUSTOMER' | 'PROVIDER', providerType = 'GARAGE'): Promise<Session> => {
    const phone = `+9177${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-batchf-${suffix}-${seq++}@example.com`,
      phone,
      otpCode: await seedRegisterOtp(prisma, phone),
      password: 'BatchF12345!',
      role,
      firstName: 'Batch',
      lastName: 'Ftest',
      ...(role === 'PROVIDER'
        ? { providerType, businessName: `BatchF Biz ${seq}`, address: 'Madhapur, Hyderabad', latitude: 17.44, longitude: 78.39 }
        : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (role === 'PROVIDER') {
      await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    }
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

  const newRequest = async (owner: Session, at = { latitude: 17.44, longitude: 78.39 }) => {
    const vehicle = await http().post(`${API}/customers/me/vehicles`).set(as(owner))
      .send({ make: 'Maruti', model: 'Swift', year: 2020, registrationNumber: `TS09BF${String(seq++).padStart(4, '0')}`, fuelType: 'PETROL' });
    expect(vehicle.status).toBe(201);
    const res = await http().post(`${API}/damage-requests`).set(as(owner)).send({
      vehicleId: vehicle.body.id, category: 'REPAIR', title: 'Dent on door', description: 'Dent on the left door',
      address: 'Madhapur, Hyderabad', ...at, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(res.status).toBe(201);
    requestIds.push(res.body.id);
    return res.body.id as string;
  };
  const quote = (garage: Session, requestId: string) =>
    http().post(`${API}/damage-requests/${requestId}/quotations`).set(as(garage))
      .send({ partsCost: 1000, labourCost: 500, warrantyDays: 30, etaDescription: '1 day' });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    for (const requestId of requestIds) {
      await prisma.outboxEvent
        .deleteMany({ where: { payload: { path: ['data', 'requestId'], equals: requestId } } })
        .catch(() => undefined);
    }
    await prisma.userBlock.deleteMany({ where: { OR: [{ blockerId: { in: users } }, { blockedId: { in: users } }] } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  it('a page link with a date that is not a date is treated as no link, not a 500', async () => {
    const customer = await register('CUSTOMER');
    const forged = Buffer.from(JSON.stringify({ createdAt: 'not-a-date', id: 'x' })).toString('base64url');
    for (const path of ['/bookings', '/notifications', '/damage-requests/my']) {
      const res = await http().get(`${API}${path}?cursor=${forged}`).set(as(customer));
      expect({ path, status: res.status }).toEqual({ path, status: 200 });
    }
  });
  it('a customer can page through every parts order (the list used to stop at the newest 50)', async () => {
    const customer = await register('CUSTOMER');
    const dealer = await register('PROVIDER', 'PARTS_DEALER');
    const part = await prisma.sparePart.create({
      data: { providerId: dealer.profileId, name: 'Oil filter', partNumber: `OF-${suffix}`, price: 300, stockQuantity: 9 },
    });
    // Two orders share a timestamp: paging must still return each exactly once.
    const t = Date.now();
    const at = [t - 3000, t - 2000, t - 2000].map((ms) => new Date(ms));
    const orders = await Promise.all(
      at.map((createdAt) =>
        prisma.sparePartOrder.create({
          data: { sparePartId: part.id, providerId: dealer.profileId, customerId: customer.profileId, unitPrice: 300, totalAmount: 300, createdAt },
        }),
      ),
    );

    const first = await http().get(`${API}/spare-parts/orders/my?limit=2`).set(as(customer));
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await http().get(`${API}/spare-parts/orders/my?limit=2&cursor=${first.body.nextCursor}`).set(as(customer));
    expect(second.status).toBe(200);
    expect(second.body.nextCursor).toBeNull();
    const seen = [...first.body.items, ...second.body.items].map((o: { id: string }) => o.id);
    expect(seen.sort()).toEqual(orders.map((o) => o.id).sort());
    await prisma.sparePartOrder.deleteMany({ where: { sparePartId: part.id } });
    await prisma.sparePart.delete({ where: { id: part.id } });
  });
  it("blocking a business withdraws its pending quote on the customer's request", async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const requestId = await newRequest(customer);
    const q = await quote(garage, requestId);
    expect(q.status).toBe(201);
    const thread = await http().post(`${API}/chat/threads`).set(as(customer)).send({ providerId: garage.profileId });
    expect(thread.status).toBe(201);

    const block = await http().post(`${API}/blocks`).set(as(customer)).send({ threadId: thread.body.id });
    expect(block.status).toBe(201);

    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: q.body.id } })).status).toBe('WITHDRAWN');
  });

  it('a quote cannot be accepted across a block (either way)', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const requestId = await newRequest(customer);
    const q = await quote(garage, requestId);
    expect(q.status).toBe(201);
    // The business blocked the customer; the quote row is still PENDING (e.g. an older block path).
    await prisma.userBlock.create({ data: { blockerId: garage.userId, blockedId: customer.userId } });

    const accepted = await http().post(`${API}/quotations/${q.body.id}/accept`).set(as(customer)).send({});
    expect(accepted.status).toBe(403);
    expect(await prisma.booking.count({ where: { quotationId: q.body.id } })).toBe(0);
    expect((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: requestId } })).status).not.toBe('ACCEPTED');
  });
  it('every request, quote and job alert says which side of a BOTH account it is for', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    // Its own spot, ~70 km out: a reused test database holds many garages at the usual point, and the
    // new-request alert goes to the nearest 50 only.
    const away = { latitude: 17.95, longitude: 78.95 };
    await prisma.providerProfile.update({ where: { id: garage.profileId }, data: away });
    const requestId = await newRequest(customer, away);
    const q = await quote(garage, requestId);
    expect(q.status).toBe(201);
    const accepted = await http().post(`${API}/quotations/${q.body.id}/accept`).set(as(customer)).send({});
    expect(accepted.status).toBe(201);
    const booking = await prisma.booking.findFirstOrThrow({ where: { quotationId: q.body.id } });
    const moved = await http().patch(`${API}/bookings/${booking.id}/status`).set(as(garage)).send({ status: 'PROVIDER_EN_ROUTE' });
    expect(moved.status).toBe(200);

    const outbox = await prisma.outboxEvent.findMany({ where: { payload: { path: ['data', 'requestId'], equals: requestId } } });
    const audienceOf = (userId: string, type: string) =>
      outbox.find((e) => (e.payload as any).userId === userId && (e.payload as any).data?.type === type)?.payload as any;
    expect(audienceOf(garage.userId, 'new_request')?.data.audience).toBe('provider');
    const rows = await prisma.notification.findMany({ where: { userId: { in: [customer.userId, garage.userId] } } });
    const row = (userId: string, type: string) => rows.find((r) => r.userId === userId && (r.data as any)?.type === type)?.data as any;
    expect(row(customer.userId, 'new_quote')?.audience).toBe('customer');
    expect(row(garage.userId, 'QUOTATION_ACCEPTED')?.audience).toBe('provider');
    expect(row(customer.userId, 'BOOKING_STATUS_CHANGED')?.audience).toBe('customer');
  });

  it('a garage position is taken and shown only on the way to the customer', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const requestId = await newRequest(customer);
    const q = await quote(garage, requestId);
    const accepted = await http().post(`${API}/quotations/${q.body.id}/accept`).set(as(customer)).send({});
    expect(accepted.status).toBe(201);
    const { id } = await prisma.booking.findFirstOrThrow({ where: { quotationId: q.body.id } });
    const send = () => http().patch(`${API}/bookings/${id}/location`).set(as(garage)).send({ latitude: 17.41, longitude: 78.44 });
    const seen = async () => {
      const [page, tracking, list] = await Promise.all(
        [`/bookings/${id}`, `/bookings/${id}/tracking`, '/bookings'].map((path) => http().get(`${API}${path}`).set(as(customer))),
      );
      expect([page.status, tracking.status, list.status]).toEqual([200, 200, 200]);
      const row = (list.body.items ?? list.body).find((b: { id: string }) => b.id === id);
      return [page.body, tracking.body, row].map((b) => [b.providerLatitude ?? null, b.providerLongitude ?? null]);
    };

    expect((await send()).status).toBe(400);
    const moved = await http().patch(`${API}/bookings/${id}/status`).set(as(garage)).send({ status: 'PROVIDER_EN_ROUTE' });
    expect(moved.status).toBe(200);
    expect((await send()).status).toBe(200);
    expect(await seen()).toEqual([[17.41, 78.44], [17.41, 78.44], [17.41, 78.44]]);

    // Never through the request or the quote list, which don't know about the live window.
    const viaRequest = await http().get(`${API}/damage-requests/${requestId}`).set(as(customer));
    const viaQuotes = await http().get(`${API}/quotations/my`).set(as(garage));
    expect(viaRequest.body.quotations[0].booking.id).toBe(id);
    expect(viaQuotes.body.items[0].booking.id).toBe(id);
    expect(JSON.stringify([viaRequest.body, viaQuotes.body])).not.toMatch(/providerLatitude|providerLongitude|etaMinutes/);

    // Arrived: the last position stays stored, and only an admin may still see it.
    await prisma.booking.update({ where: { id }, data: { status: 'IN_PROGRESS' } });
    expect((await send()).status).toBe(400);
    expect(await seen()).toEqual([[null, null], [null, null], [null, null]]);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id } })).providerLatitude).toBe(17.41);
  });

  it('an app build from before paging still gets the plain list of orders', async () => {
    const customer = await register('CUSTOMER');
    const res = await http().get(`${API}/spare-parts/orders/my`).set(as(customer));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});
