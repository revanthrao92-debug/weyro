/**
 * Audit #21: store-review / test accounts (User.isDemo) and real accounts never meet, so the review
 * accounts can live on production. Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string };

describe('Demo accounts are kept apart from real ones (audit #21, Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];
  let demoCustomer: Session, demoGarage: Session, demoDealer: Session, realCustomer: Session, realGarage: Session;
  let demoRequestId: string, realRequestId: string, demoPartId: string;

  const register = async (role: 'CUSTOMER' | 'PROVIDER', demo: boolean, providerType?: 'GARAGE' | 'PARTS_DEALER'): Promise<Session> => {
    const phone = `+9173${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-demo-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone),
      password: 'DemoWorld123!', role, firstName: 'Demo', lastName: 'Test',
      ...(providerType ? { providerType, businessName: `Demo ${providerType} ${seq}`, address: 'Madhapur', latitude: 17.44, longitude: 78.39 } : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    await prisma.user.update({ where: { id: res.user.id }, data: { isDemo: demo } });
    if (providerType) await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });
  const newRequest = async (s: Session, plate: string) => {
    const vehicle = await http().post(`${API}/customers/me/vehicles`).set(as(s))
      .send({ make: 'Honda', model: 'City', year: 2022, registrationNumber: plate, fuelType: 'PETROL' });
    const req = await http().post(`${API}/damage-requests`).set(as(s)).send({
      vehicleId: vehicle.body.id, category: 'REPAIR', title: 'Bumper crack', description: 'Scratch on the bumper',
      address: 'Road 3, Jubilee Hills', latitude: 17.43, longitude: 78.41, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(req.status).toBe(201);
    requestIds.push(req.body.id);
    return req.body.id as string;
  };
  const feedIds = async (s: Session) =>
    ((await http().get(`${API}/damage-requests/feed`).set(as(s))).body.items ?? []).map((r: { id: string }) => r.id);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    demoCustomer = await register('CUSTOMER', true);
    demoGarage = await register('PROVIDER', true, 'GARAGE');
    demoDealer = await register('PROVIDER', true, 'PARTS_DEALER');
    realCustomer = await register('CUSTOMER', false);
    realGarage = await register('PROVIDER', false, 'GARAGE');
    demoRequestId = await newRequest(demoCustomer, `TS09DM${suffix.slice(-4)}`);
    realRequestId = await newRequest(realCustomer, `TS09RL${suffix.slice(-4)}`);
    const part = await http().post(`${API}/spare-parts`).set(as(demoDealer))
      .send({ name: 'Demo headlamp', partNumber: `DEMO-${suffix}`, condition: 'OEM', price: 999, stockQuantity: 5 });
    expect(part.status).toBe(201);
    demoPartId = part.body.id;
  });

  afterAll(async () => {
    for (const requestId of requestIds) {
      await prisma.outboxEvent.deleteMany({ where: { payload: { path: ['data', 'requestId'], equals: requestId } } }).catch(() => undefined);
    }
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  it('feeds: a demo garage sees only demo requests, a real garage only real ones', async () => {
    const demoFeed = await feedIds(demoGarage);
    expect(demoFeed).toContain(demoRequestId);
    expect(demoFeed).not.toContain(realRequestId);
    const realFeed = await feedIds(realGarage);
    expect(realFeed).toContain(realRequestId);
    expect(realFeed).not.toContain(demoRequestId);
  });

  it('new-request alerts never cross the line', async () => {
    const pinged = async (requestId: string) =>
      (await prisma.outboxEvent.findMany({ where: { payload: { path: ['data', 'requestId'], equals: requestId } } }))
        .map((e) => (e.payload as { userId?: string }).userId);
    // Positive side first, so the check can't pass just because nothing is read.
    expect(await pinged(demoRequestId)).toContain(demoGarage.userId);
    expect(await pinged(realRequestId)).toContain(realGarage.userId);
    expect(await pinged(demoRequestId)).not.toContain(realGarage.userId);
    expect(await pinged(realRequestId)).not.toContain(demoGarage.userId);
  });

  it('quotes: a garage can\'t quote across the line', async () => {
    const quote = { partsCost: 1000, labourCost: 500, warrantyDays: 30, etaDescription: '1 day' };
    expect((await http().post(`${API}/damage-requests/${demoRequestId}/quotations`).set(as(realGarage)).send(quote)).status).toBe(403);
    expect((await http().post(`${API}/damage-requests/${realRequestId}/quotations`).set(as(demoGarage)).send(quote)).status).toBe(403);
    expect((await http().post(`${API}/damage-requests/${demoRequestId}/quotations`).set(as(demoGarage)).send(quote)).status).toBe(201);
  });

  it('parts: demo parts are hidden from real and signed-out shoppers, shown to demo ones, and can\'t be ordered across', async () => {
    const ids = async (headers: Record<string, string> = {}) =>
      ((await http().get(`${API}/spare-parts?search=DEMO-${suffix}`).set(headers)).body.items ?? []).map((p: { id: string }) => p.id);
    expect(await ids()).not.toContain(demoPartId);
    expect(await ids(as(realCustomer))).not.toContain(demoPartId);
    expect(await ids(as(demoCustomer))).toContain(demoPartId);
    const order = { quantity: 1, shippingName: 'Asha', shippingPhone: '+919876543210', shippingAddress: 'Road 3', shippingCity: 'Hyderabad', shippingPincode: '500033' };
    expect((await http().post(`${API}/spare-parts/${demoPartId}/orders`).set(as(realCustomer)).send(order)).status).toBe(403);
  });

  it('opening by id: requests and parts from the other world are "not found"', async () => {
    expect((await http().get(`${API}/damage-requests/${demoRequestId}`).set(as(realGarage))).status).toBe(404);
    expect((await http().get(`${API}/damage-requests/${realRequestId}`).set(as(demoGarage))).status).toBe(404);
    expect((await http().get(`${API}/damage-requests/${demoRequestId}`).set(as(demoGarage))).status).toBe(200);
    expect((await http().get(`${API}/spare-parts/${demoPartId}`).set(as(realCustomer))).status).toBe(404);
    expect((await http().get(`${API}/spare-parts/${demoPartId}`).set(as(demoCustomer))).status).toBe(200);
  });

  it('chat: a real customer can\'t start a chat with a demo business', async () => {
    const res = await http().post(`${API}/chat/threads`).set(as(realCustomer)).send({ providerId: demoGarage.profileId });
    expect(res.status).toBe(403);
  });
});
