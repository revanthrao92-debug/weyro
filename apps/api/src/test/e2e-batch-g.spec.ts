/**
 * Batch G (2026-12-23): sign-up codes on staging, editing a saved vehicle, the admin record page.
 * Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { env } from '../config/env.config';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string; phone: string; email: string };

describe('Batch G (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const phones: string[] = [];

  const newPhone = () => {
    const phone = `+9178${suffix}${seq++}`;
    phones.push(phone);
    return phone;
  };
  const signUpBody = (phone: string, otpCode: string) => ({
    email: `e2e-batchg-${suffix}-${seq++}@example.com`,
    phone,
    otpCode,
    password: 'BatchG12345!',
    role: 'CUSTOMER',
    firstName: 'Lakshmi',
    lastName: 'Secretname',
  });
  const register = async (role: 'CUSTOMER' | 'PROVIDER' = 'CUSTOMER'): Promise<Session> => {
    const phone = newPhone();
    const body = signUpBody(phone, await seedRegisterOtp(prisma, phone));
    const res = (await app.get(AuthService).register({
      ...body,
      role,
      ...(role === 'PROVIDER'
        ? { providerType: 'GARAGE', businessName: 'BatchG Garage', address: 'Madhapur, Hyderabad', latitude: 17.44, longitude: 78.39 }
        : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    const profileId = res.user.customerProfile?.id ?? res.user.providerProfile?.id;
    return { token: res.accessToken, userId: res.user.id, profileId, phone, email: body.email };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    const owned = { customer: { userId: { in: users } } };
    await prisma.driverBooking.deleteMany({ where: owned }).catch(() => undefined);
    await prisma.sparePartOrder.deleteMany({ where: owned }).catch(() => undefined);
    await prisma.booking.deleteMany({ where: owned }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await prisma.oTP.deleteMany({ where: { phone: { in: phones } } }).catch(() => undefined);
    await app.close();
  });

  describe('sign-up code on staging', () => {
    const saved = { APP_ENV: env.APP_ENV, SMS_PROVIDER: env.SMS_PROVIDER, OTP_DEBUG_ECHO: env.OTP_DEBUG_ECHO };
    beforeEach(() => Object.assign(env, { APP_ENV: 'staging', SMS_PROVIDER: 'console', OTP_DEBUG_ECHO: 'false' }));
    afterEach(() => Object.assign(env, saved));
    const sendCode = (phone: string, purpose: string) => http().post(`${API}/auth/send-otp`).send({ phone, purpose });

    it('a new tester can sign up with the code from the reply', async () => {
      const phone = newPhone();
      const sent = await sendCode(phone, 'register');
      expect(sent.status).toBe(201);
      expect(sent.body.code).toMatch(/^\d{6}$/);
      const res = await http().post(`${API}/auth/register`).send(signUpBody(phone, sent.body.code));
      expect(res.status).toBe(201);
      users.push(res.body.user.id);
      // No code issued before the account existed may survive to open it.
      expect(await prisma.oTP.findUnique({ where: { phone } })).toBeNull();
    });

    it('a number with an account never gets its code back, however the phone is typed', async () => {
      const [first, second] = [await register(), await register()];
      const typed = `${first.phone.slice(0, 3)} ${first.phone.slice(3, 8)} ${first.phone.slice(8)}`;
      const spaced = await sendCode(typed, 'register');
      expect(spaced.status).toBe(201);
      expect(spaced.body).not.toHaveProperty('code');
      const reset = await sendCode(second.phone, 'reset_password');
      expect(reset.status).toBe(201);
      expect(reset.body).not.toHaveProperty('code');
    });
  });

  it('editing a saved vehicle can change details and clear the optional ones, for the owner only', async () => {
    const [owner, other] = [await register(), await register()];
    const made = await http().post(`${API}/customers/me/vehicles`).set(as(owner)).send({
      make: 'Tata', model: 'Nexon', year: 2021, registrationNumber: 'TS09BG0001', vinNumber: 'VIN12345', color: 'Blue',
    });
    expect(made.status).toBe(201);
    const edit = (who: Session) =>
      http().patch(`${API}/customers/me/vehicles/${made.body.id}`).set(as(who))
        .send({ model: 'Punch', registrationNumber: 'ts 09 bg 0002', vinNumber: null, color: null });
    expect((await edit(other)).status).toBe(404);
    const res = await edit(owner);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ make: 'Tata', model: 'Punch', registrationNumber: 'TS09BG0002', vinNumber: null, color: null });
  });

  it('blocking someone also removes their unread messages from the count', async () => {
    const [customer, garage] = [await register(), await register('PROVIDER')];
    await prisma.providerProfile.update({ where: { id: garage.profileId }, data: { verificationStatus: 'VERIFIED' } });
    const thread = await http().post(`${API}/chat/threads`).set(as(customer)).send({ providerId: garage.profileId });
    expect(thread.status).toBe(201);
    const sent = await http().post(`${API}/chat/threads/${thread.body.id}/messages`).set(as(garage)).send({ content: 'Hello' });
    expect(sent.status).toBe(201);
    const unread = async () => (await http().get(`${API}/chat/unread-count`).set(as(customer))).body.unreadCount;
    expect(await unread()).toBe(1);
    expect((await http().post(`${API}/blocks`).set(as(customer)).send({ threadId: thread.body.id })).status).toBe(201);
    expect(await unread()).toBe(0);
  });

  describe('admin record page', () => {
    const PLACE = 'Flat 77 Privatelane';
    let customer: Session;
    let admin: { Authorization: string };
    const refs: Record<string, string> = {};
    const open = (ref: string) => http().get(`${API}/admin/records/${ref}`).set(admin);

    beforeAll(async () => {
      customer = await register();
      const garage = await register('PROVIDER');
      const adminUser = await prisma.user.create({
        data: {
          email: `e2e-batchg-admin-${suffix}@example.com`, phone: newPhone(), passwordHash: '',
          role: 'ADMIN', phoneVerified: true, totpEnabledAt: new Date(),
        },
      });
      users.push(adminUser.id);
      const token = await app.get(JwtService).signAsync(
        { sub: adminUser.id, email: adminUser.email, phone: adminUser.phone, role: 'ADMIN' },
        { secret: env.JWT_ACCESS_SECRET, expiresIn: '5m' },
      );
      admin = { Authorization: `Bearer ${token}` };

      const customerId = customer.profileId;
      const providerId = garage.profileId;
      const at = { latitude: 17.44, longitude: 78.39 };
      const day = 86_400_000;
      const vehicle = await prisma.vehicle.create({
        data: { customerId, make: 'Tata', model: 'Nexon', year: 2021, registrationNumber: 'TS09BG7777' },
      });
      const req = await prisma.serviceRequest.create({
        data: {
          customerId, vehicleId: vehicle.id, category: 'REPAIR', title: 'Dent on door', description: `Come to ${PLACE}`,
          address: PLACE, ...at, urgency: 'NORMAL', status: 'COMPLETED', expiresAt: new Date(Date.now() + day),
        },
      });
      const quote = await prisma.quotation.create({
        data: {
          requestId: req.id, providerId, partsCost: 1000, labourCost: 500, totalCost: 1500, warrantyDays: 30,
          etaDescription: '1 day', status: 'ACCEPTED',
        },
      });
      const job = await prisma.booking.create({
        data: { quotationId: quote.id, requestId: req.id, customerId, providerId, status: 'COMPLETED', completedAt: new Date() },
      });
      const payment = await prisma.payment.create({
        data: { bookingId: job.id, amount: 1500, status: 'RELEASED', paidAt: new Date() },
      });
      const refund = await prisma.refund.create({
        data: { paymentId: payment.id, amount: 200, status: 'PROCESSED', reason: 'Part returned' },
      });
      const part = await prisma.sparePart.create({
        data: { providerId, name: 'Brake pads', partNumber: 'BP-1', compatibleMakes: ['Tata'], compatibleModels: [], price: 900 },
      });
      const order = await prisma.sparePartOrder.create({
        data: {
          sparePartId: part.id, providerId, customerId, quantity: 2, unitPrice: 900, totalAmount: 1800, status: 'PAID',
          fulfillmentStatus: 'DELIVERED', shippingName: 'Lakshmi Secretname', shippingPhone: customer.phone, shippingAddress: PLACE,
        },
      });
      const trip = await prisma.driverBooking.create({
        data: {
          customerId, driverId: providerId, vehicleId: vehicle.id, status: 'COMPLETED', engagement: 'HOURLY',
          scheduleMode: 'SCHEDULED', pickupAddress: PLACE, pickupLatitude: at.latitude, pickupLongitude: at.longitude,
          startAt: new Date(), endAt: new Date(Date.now() + 7_200_000), durationHours: 2, cancellationReason: `Waited at ${PLACE}`,
          baseAmount: 500, platformFee: 50, totalAmount: 550, driverEarning: 450,
        },
      });
      Object.assign(refs, { R: req.ref, Q: quote.ref, J: job.ref, P: payment.ref, F: refund.ref, O: order.ref, T: trip.ref });
    });

    it.each([
      ['R', 'Request', null, ['Q', 'J']],
      ['Q', 'Quote', 1500, ['R', 'J']],
      ['J', 'Job', 1500, ['R', 'Q', 'P', 'F']],
      ['P', 'Payment', 1500, ['J', 'F']],
      ['F', 'Refund', 200, ['P', 'J']],
      ['O', 'Parts order', 1800, []],
      ['T', 'Driver trip', 550, []],
    ])('%s: opens as a %s with its amount and linked records', async (type, label, amount, linked) => {
      const res = await open(refs[type]);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ref: refs[type], type, label, amount });
      expect(res.body.linked.map((l: { ref: string }) => l.ref)).toEqual(linked.map((t) => refs[t]));
    });

    it('shows the customer to an admin, and is closed to everyone else', async () => {
      const res = await open(refs.J);
      expect(res.body.people[0]).toMatchObject({ role: 'Customer', name: 'Lakshmi Secretname', phone: customer.phone });
      expect((await http().get(`${API}/admin/records/${refs.J}`).set(as(customer))).status).toBe(403);
      expect((await http().get(`${API}/admin/records/${refs.J}`)).status).toBe(401);
    });

    it('after the customer deletes their account no record shows who or where they were', async () => {
      expect((await http().delete(`${API}/auth/me`).set(as(customer))).status).toBe(200);
      const leaks: string[] = [];
      for (const [type, ref] of Object.entries(refs)) {
        const res = await open(ref);
        expect(res.status).toBe(200);
        const shown = JSON.stringify(res.body);
        for (const secret of ['Lakshmi', 'Secretname', PLACE, customer.phone, customer.email, 'TS09BG7777']) {
          if (shown.includes(secret)) leaks.push(`${type}: ${secret}`);
        }
      }
      expect(leaks).toEqual([]);
    });
  });
});
