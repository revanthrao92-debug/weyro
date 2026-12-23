/**
 * Self-service account deletion (App Store / Play Store requirement). Real app + database.
 * Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string; phone: string };

describe('DELETE /auth/me (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];

  const register = async (role: 'CUSTOMER' | 'PROVIDER', phone = `+9174${suffix}${seq++}`): Promise<Session> => {
    const res = (await app.get(AuthService).register({
      email: `e2e-del-${suffix}-${seq++}@example.com`,
      phone,
      otpCode: await seedRegisterOtp(prisma, phone),
      password: 'DeleteTest123!',
      role,
      firstName: 'Delete',
      lastName: 'Me',
      ...(role === 'PROVIDER'
        ? { providerType: 'GARAGE', businessName: `Del Garage ${seq}`, address: 'Madhapur, Hyderabad', latitude: 17.44, longitude: 78.39 }
        : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (role === 'PROVIDER') {
      await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    }
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id, phone };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

  const newRequest = async (owner: Session) => {
    const vehicle = await http().post(`${API}/customers/me/vehicles`).set(as(owner))
      .send({ make: 'Maruti', model: 'Swift', year: 2020, registrationNumber: `TS09DL${String(seq++).padStart(4, '0')}`, fuelType: 'PETROL' });
    expect(vehicle.status).toBe(201);
    const res = await http().post(`${API}/damage-requests`).set(as(owner)).send({
      vehicleId: vehicle.body.id, category: 'REPAIR', title: 'Dent on door', description: 'Dent on the left front door',
      address: 'Flat 4, Road 12, Banjara Hills', latitude: 17.41, longitude: 78.44, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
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
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  it('erases personal data, keeps records, ends sessions, frees the phone number', async () => {
    const customer = await register('CUSTOMER');
    const requestId = await newRequest(customer);

    const res = await http().delete(`${API}/auth/me`).set(as(customer));
    expect(res.status).toBe(200);

    const user = await prisma.user.findUnique({ where: { id: customer.userId }, include: { customerProfile: true } });
    expect(user).toMatchObject({ email: null, phone: `deleted:${customer.userId}`, isActive: false });
    expect(user!.deletedAt).not.toBeNull();
    expect(user!.customerProfile).toMatchObject({ firstName: 'Deleted', lastName: 'user' });
    const req = await prisma.serviceRequest.findUnique({ where: { id: requestId } });
    expect(req).toMatchObject({ status: 'CANCELLED', address: 'Deleted' }); // row kept, address gone
    const vehicles = await prisma.vehicle.findMany({ where: { customerId: customer.profileId } });
    expect(vehicles.every((v) => v.registrationNumber === 'DELETED')).toBe(true);

    // The old token is dead and the old password no longer works.
    expect((await http().get(`${API}/auth/me`).set(as(customer))).status).toBe(401);
    expect((await http().post(`${API}/auth/login`).send({ emailOrPhone: customer.phone, password: 'DeleteTest123!' })).status).toBe(401);

    // The same phone number can sign up again as a new person.
    const again = await register('CUSTOMER', customer.phone);
    expect(again.userId).not.toBe(customer.userId);
  });

  it('is refused while a job is open, for both the customer and the garage', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const requestId = await newRequest(customer);
    const quote = await http().post(`${API}/damage-requests/${requestId}/quotations`).set(as(garage))
      .send({ partsCost: 1000, labourCost: 500, warrantyDays: 30, etaDescription: '1 day' });
    expect(quote.status).toBe(201);
    const accepted = await http().post(`${API}/quotations/${quote.body.id}/accept`).set(as(customer)).send({});
    expect(accepted.status).toBe(201);

    for (const who of [customer, garage]) {
      const res = await http().delete(`${API}/auth/me`).set(as(who));
      expect(res.status).toBe(409);
      expect((await prisma.user.findUnique({ where: { id: who.userId } }))!.deletedAt).toBeNull();
    }
  });
});
