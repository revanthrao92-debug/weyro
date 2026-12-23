/**
 * Price guide for customers (docs/PRICE_SUGGESTIONS_PLAN.md): only real numbers, never from too
 * little data, never shown to businesses. Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { generateTotpSecret, totpAt } from '../common/auth/totp';
import { seedRegisterOtp } from './otp-helper';
import { clearPriceGuideCache } from '../modules/damage-requests/price-guide';

type Session = { token: string; userId: string; profileId: string; phone: string };

describe('Price guide (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const users: string[] = [];
  const password = 'PriceGuide123!';
  const http = () => request(app.getHttpServer());
  let customer: Session, admin: Session, towing: Session;
  const garages: Session[] = [];
  let demoGarage: Session, unverifiedGarage: Session;
  let requestId: string;

  const register = async (role: 'CUSTOMER' | 'PROVIDER', providerType?: string, verified = true): Promise<Session> => {
    const phone = `+9171${suffix.slice(-6)}${String(seq++).padStart(2, '0')}`; // +91 and 10 digits
    const res = (await app.get(AuthService).register({
      email: `e2e-price-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone), password,
      role, firstName: 'Price', lastName: 'Guide',
      ...(providerType ? { providerType, businessName: `Price ${providerType} ${seq}`, address: 'Madhapur', latitude: 17.44, longitude: 78.39 } : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (providerType && verified) await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id, phone };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });
  const setPrice = (garage: Session, body: Record<string, unknown>) =>
    http().put(`${API}/admin/providers/${garage.profileId}/prices`).set(as(admin)).send(body);
  const oilChangeSuv = { jobType: 'OIL_CHANGE', carSize: 'SUV' };
  const guide = async (viewer = customer) => (await http().get(`${API}/damage-requests/${requestId}`).set(as(viewer))).body.priceGuide;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);

    customer = await register('CUSTOMER');
    for (let i = 0; i < 5; i++) garages.push(await register('PROVIDER', 'GARAGE'));
    demoGarage = await register('PROVIDER', 'GARAGE');
    await prisma.user.update({ where: { id: demoGarage.userId }, data: { isDemo: true } });
    unverifiedGarage = await register('PROVIDER', 'GARAGE', false);
    towing = await register('PROVIDER', 'TOWING');

    const adminReg = await register('CUSTOMER');
    const totpSecret = generateTotpSecret();
    await prisma.user.update({ where: { id: adminReg.userId }, data: { role: 'ADMIN', totpSecret, totpEnabledAt: new Date() } });
    const login = await http().post(`${API}/auth/login`).send({ emailOrPhone: adminReg.phone, password, totpCode: totpAt(totpSecret, Math.floor(Date.now() / 30_000)) });
    expect(login.status).toBe(201);
    admin = { ...adminReg, token: login.body.accessToken };

    // A Hyundai Creta (an SUV) needing an oil change: job type from the form, size from the model.
    const vehicle = await http().post(`${API}/customers/me/vehicles`).set(as(customer))
      .send({ make: 'Hyundai', model: 'Creta', year: 2022, registrationNumber: `TS10PG${suffix.slice(-4)}`, fuelType: 'PETROL' });
    const req = await http().post(`${API}/damage-requests`).set(as(customer)).send({
      vehicleId: vehicle.body.id, category: 'MAINTENANCE', jobType: 'OIL_CHANGE', title: 'Oil & filter',
      description: 'Oil and filter change', address: 'Road 3, Jubilee Hills', latitude: 17.43, longitude: 78.41,
      urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(req.status).toBe(201);
    requestId = req.body.id;
  });

  afterAll(async () => {
    await prisma.outboxEvent.deleteMany({ where: { payload: { path: ['data', 'requestId'], equals: requestId } } }).catch(() => undefined);
    await prisma.serviceRequest.deleteMany({ where: { customer: { userId: { in: users } } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  it('the request remembers its job type, and the car size from the model', async () => {
    const row = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: requestId } });
    expect(row).toMatchObject({ jobType: 'OIL_CHANGE', carSize: 'SUV' });
  });

  it('a job type from another service is refused', async () => {
    const res = await http().post(`${API}/damage-requests`).set(as(customer)).send({
      category: 'MAINTENANCE', jobType: 'CERAMIC_COATING', title: 'Mixed up', description: 'Wrong job type',
      address: 'Road 3, Jubilee Hills', latitude: 17.43, longitude: 78.41, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(res.status).toBe(400);
  });

  it('a luxury car counts as luxury even when the detailing form says Sedan; BODYWORK accepts repair jobs', async () => {
    const res = await http().post(`${API}/damage-requests`).set(as(customer)).send({
      category: 'DETAILING', jobType: 'CERAMIC_COATING', carSize: 'SEDAN', vehicleMake: 'BMW', vehicleModel: '3 Series', vehicleYear: 2021,
      title: 'Ceramic coating', description: 'Ceramic coating please', address: 'Road 3, Jubilee Hills', latitude: 17.43, longitude: 78.41,
      urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(res.status).toBe(201);
    expect(await prisma.serviceRequest.findUniqueOrThrow({ where: { id: res.body.id } })).toMatchObject({ carSize: 'LUXURY' });
    const legacy = await http().post(`${API}/damage-requests`).set(as(customer)).send({
      category: 'BODYWORK', jobType: 'BODY_PANEL_REPAIR', title: 'Door dent', description: 'Dent on the door',
      address: 'Road 3, Jubilee Hills', latitude: 17.43, longitude: 78.41, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(legacy.status).toBe(201);
  });

  it('no prices: nothing is shown', async () => {
    expect(await guide()).toBeNull();
  });

  it('two garages, a demo garage and an unverified one are not enough', async () => {
    expect((await setPrice(garages[0], { ...oilChangeSuv, lowPrice: 1800, highPrice: 2400 })).status).toBe(200);
    expect((await setPrice(garages[1], { ...oilChangeSuv, lowPrice: 2000, highPrice: 2600 })).status).toBe(200);
    expect((await setPrice(demoGarage, { ...oilChangeSuv, lowPrice: 100, highPrice: 200 })).status).toBe(200);
    expect((await setPrice(unverifiedGarage, { ...oilChangeSuv, lowPrice: 100, highPrice: 200 })).status).toBe(200);
    expect(await guide()).toBeNull();
  });

  it('with three real garages the customer sees an estimate that says where it comes from', async () => {
    expect((await setPrice(garages[2], { ...oilChangeSuv, lowPrice: 2200, highPrice: 2800 })).status).toBe(200);
    expect(await guide()).toEqual({ low: 2000, high: 2600, basis: { kind: 'GARAGE_PRICE_LISTS', garages: 3 } });
  });

  it('businesses never see it (they would quote to it)', async () => {
    const res = await http().get(`${API}/damage-requests/${requestId}`).set(as(garages[0]));
    expect(res.status).toBe(200);
    expect(res.body.priceGuide).toBeUndefined();
  });

  it('bad prices and jobs a business does not do are refused; saving is audit-logged', async () => {
    expect((await setPrice(garages[0], { ...oilChangeSuv, lowPrice: 3000, highPrice: 1000 })).status).toBe(400);
    expect((await setPrice(garages[0], { ...oilChangeSuv, lowPrice: 0, highPrice: 1000 })).status).toBe(400);
    expect((await setPrice(towing, { jobType: 'CERAMIC_COATING', carSize: 'SUV', lowPrice: 5000, highPrice: 9000 })).status).toBe(400);
    // Overwriting keeps the old range in the audit row.
    expect((await setPrice(garages[0], { ...oilChangeSuv, lowPrice: 1800, highPrice: 2400 })).status).toBe(200);
    const last = await prisma.auditLog.findFirst({ where: { action: 'garage_price.save', entityId: garages[0].profileId }, orderBy: { createdAt: 'desc' } });
    expect(last?.oldValues).toMatchObject({ lowPrice: 1800, highPrice: 2400 });
  });

  it('only admins can enter prices', async () => {
    const res = await http().put(`${API}/admin/providers/${garages[0].profileId}/prices`).set(as(garages[0]))
      .send({ ...oilChangeSuv, lowPrice: 1, highPrice: 2 });
    expect(res.status).toBe(403);
  });

  it('20 real quotes from 5 garages replace the estimate; withdrawn and demo quotes never count', async () => {
    const make = (n: number) =>
      Promise.all(Array.from({ length: n }, (_, i) => prisma.serviceRequest.create({
        data: {
          customerId: customer.profileId, category: 'MAINTENANCE', jobType: 'OIL_CHANGE', carSize: 'SUV',
          title: `Oil change ${i}`, description: 'Oil change', address: 'Road 3, Jubilee Hills', latitude: 17.43, longitude: 78.41,
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
        },
      })));
    const requests = await make(4);
    let total = 1000;
    for (const r of requests) {
      for (const g of garages) {
        total += 100;
        await prisma.quotation.create({
          data: { requestId: r.id, providerId: g.profileId, partsCost: total - 500, labourCost: 500, totalCost: total, etaDescription: 'Same day' },
        });
      }
    }
    // Noise that must be ignored: a withdrawn quote and a demo garage's quote.
    const extra = await make(1);
    await prisma.quotation.create({ data: { requestId: extra[0].id, providerId: garages[0].profileId, partsCost: 1, labourCost: 1, totalCost: 2, etaDescription: 'x', status: 'WITHDRAWN' } });
    await prisma.quotation.create({ data: { requestId: extra[0].id, providerId: demoGarage.profileId, partsCost: 1, labourCost: 1, totalCost: 2, etaDescription: 'x' } });

    clearPriceGuideCache(); // quotes were written straight to the database, past the 5-min cache
    const g = await guide();
    expect(g.basis).toEqual({ kind: 'WEYRO_QUOTES', quotes: 20, garages: 5 });
    expect(g.low).toBeGreaterThanOrEqual(1500);
    expect(g.high).toBeLessThanOrEqual(2700);
    expect(g.low).toBeLessThanOrEqual(g.high);
  });
});
