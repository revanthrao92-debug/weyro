/**
 * Batch C security-audit regressions (#24, #29, #34). Real app + database.
 * Run via `npm run test:e2e -w @weyro/api` (scratch DB weyro_e2e_opencode).
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { AccountDeletionService } from '../modules/auth/account-deletion.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string; phone: string };

describe('Batch C regressions (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];
  const orderIds: string[] = [];
  const sparePartIds: string[] = [];

  const register = async (
    role: 'CUSTOMER' | 'PROVIDER',
    phone = `+9175${suffix}${String(seq++).padStart(3, '0')}`,
    lastName = 'Sharma',
  ): Promise<Session> => {
    const res = (await app.get(AuthService).register({
      email: `e2e-bc-${suffix}-${seq++}@example.com`,
      phone,
      otpCode: await seedRegisterOtp(prisma, phone),
      password: 'BatchCTest123!',
      role,
      firstName: 'Rohit',
      lastName,
      ...(role === 'PROVIDER'
        ? { providerType: 'GARAGE', businessName: `BC Garage ${seq}`, address: 'Madhapur, Hyderabad', latitude: 17.44, longitude: 78.39 }
        : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (role === 'PROVIDER') {
      await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    }
    return {
      token: res.accessToken,
      userId: res.user.id,
      profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id,
      phone,
    };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

  const newRequest = async (owner: Session) => {
    const vehicle = await http().post(`${API}/customers/me/vehicles`).set(as(owner))
      .send({ make: 'Maruti', model: 'Swift', year: 2020, registrationNumber: `TS09BC${String(seq++).padStart(4, '0')}`, fuelType: 'PETROL' });
    expect(vehicle.status).toBe(201);
    const res = await http().post(`${API}/damage-requests`).set(as(owner)).send({
      vehicleId: vehicle.body.id, category: 'REPAIR', title: 'Dent on door', description: 'Dent on the left front door',
      address: 'Flat 4, Road 12, Banjara Hills, Hyderabad', latitude: 17.41, longitude: 78.44, urgency: 'NORMAL',
      mediaUrls: [], damagePhotos: [],
    });
    expect(res.status).toBe(201);
    requestIds.push(res.body.id);
    return res.body.id as string;
  };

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
    if (orderIds.length) await prisma.sparePartOrder.deleteMany({ where: { id: { in: orderIds } } }).catch(() => undefined);
    if (sparePartIds.length) await prisma.sparePart.deleteMany({ where: { id: { in: sparePartIds } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  // ── #29: no customer identity before a provider wins ────────────────────
  it('#29 masks customer lastName and avatar in the provider feed and request detail', async () => {
    const customer = await register('CUSTOMER', undefined, 'Sharma');
    await prisma.customerProfile.update({ where: { id: customer.profileId }, data: { avatarUrl: 'avatars/pic.jpg' } });
    const requestId = await newRequest(customer);

    const garage = await register('PROVIDER');

    // The geo feed (the branch a located provider gets) selects no customer at all.
    const feed = await http().get(`${API}/damage-requests/feed`).set(as(garage));
    expect(feed.status).toBe(200);
    const item = feed.body.items.find((r: any) => r.id === requestId);
    expect(item).toBeTruthy();
    expect(item.customer).toBeUndefined();

    const detail = await http().get(`${API}/damage-requests/${requestId}`).set(as(garage));
    expect(detail.status).toBe(200);
    expect(detail.body.customer.firstName).toBe('Rohit');
    expect(detail.body.customer.lastName).toBe('S.');
    expect(detail.body.customer.avatarUrl).toBeNull();

    // The owner still sees their own full record (media keys come back signed).
    const own = await http().get(`${API}/damage-requests/${requestId}`).set(as(customer));
    expect(own.status).toBe(200);
    expect(own.body.customer.lastName).toBe('Sharma');
    expect(own.body.customer.avatarUrl).toMatch(/avatars(%2F|\/)pic\.jpg/);
  });

  // ── #34: blocking by raw userId needs a relationship ─────────────────────
  it('#34 refuses a stranger block and allows one after a chat thread exists', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const stranger = await register('CUSTOMER');

    const blocked = await http().post(`${API}/blocks`).set(as(customer)).send({ userId: stranger.userId });
    expect(blocked.status).toBe(403);

    const thread = await http().post(`${API}/chat/threads`).set(as(customer)).send({ providerId: garage.profileId });
    expect([200, 201]).toContain(thread.status);

    const ok = await http().post(`${API}/blocks`).set(as(customer)).send({ userId: garage.userId });
    expect([200, 201]).toContain(ok.status);
    expect(ok.body.blocked).toBe(true);
  });

  // ── #24: deletion scrubs retained parts orders and the OTP send log ──────
  it('#24 nulls shipping identity on delivered parts orders and keeps the OTP send log', async () => {
    const dealer = await register('PROVIDER');
    const customer = await register('CUSTOMER');

    const part = await prisma.sparePart.create({
      data: { providerId: dealer.profileId, name: 'Brake pads', partNumber: `BP-${suffix}`, price: 1500 },
    });
    sparePartIds.push(part.id);
    const order = await prisma.sparePartOrder.create({
      data: {
        sparePartId: part.id,
        providerId: dealer.profileId,
        customerId: customer.profileId,
        unitPrice: 1500,
        totalAmount: 1500,
        status: 'PAID',
        fulfillmentStatus: 'DELIVERED',
        shippingName: 'Rohit Sharma',
        shippingPhone: customer.phone,
        shippingAddress: 'Flat 4, Road 12, Banjara Hills',
        shippingCity: 'Hyderabad',
        shippingPincode: '500034',
      },
    });
    orderIds.push(order.id);
    await prisma.otpSend.create({ data: { phone: customer.phone, knownUser: true } });

    await app.get(AccountDeletionService).deleteAccount(customer.userId);

    const after = await prisma.sparePartOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.shippingName).toBeNull();
    expect(after.shippingPhone).toBeNull();
    expect(after.shippingAddress).toBeNull();
    expect(after.shippingCity).toBe('Hyderabad'); // coarse location kept for accounting
    // Kept: the 48 h send log is what limits OTPs per phone; deleting it would reset the cap.
    expect(await prisma.otpSend.count({ where: { phone: customer.phone } })).toBe(1);
  });
});
