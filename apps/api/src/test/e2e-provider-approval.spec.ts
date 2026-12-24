/**
 * Provider approval (2026-12-24): the owner's name is saved for the admin's ID check and never reaches
 * a customer; the business is told what the admin decided. Real app + database. Run via `npm run test:e2e -w @weyro/api`.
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

type Session = { token: string; userId: string; profileId: string };

describe('Provider approval (Postgres)', () => {
  const API = '/api/v1';
  const OWNER = 'Ownerfirst Ownerlast';
  const NOTE = 'PRIVATE-ADMIN-NOTE';
  const REVIEWER = 'PRIVATE-REVIEWER';
  const DOCUMENT = 'PRIVATE-DOCUMENT';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: { Authorization: string };
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });
  const newPhone = () => `+9174${suffix.slice(-6)}${String(seq++).padStart(2, '0')}`;

  /** Through the real sign-up route, so the shared validation (and its default names) runs. */
  const signUp = async (role: 'CUSTOMER' | 'PROVIDER' | 'BOTH', extra: object = {}): Promise<Session> => {
    const phone = newPhone();
    const res = await http().post(`${API}/auth/register`).send({
      email: `e2e-approval-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone),
      password: 'Approve12345!', role, firstName: ' Ownerfirst ', lastName: 'Ownerlast ',
      ...(role === 'CUSTOMER'
        ? { firstName: 'Priya', lastName: 'Rao' }
        : { providerType: 'GARAGE', businessName: `Approval Garage ${seq}`, address: 'Madhapur', latitude: 17.44, longitude: 78.39 }),
      ...extra,
    });
    expect(res.status).toBe(201);
    users.push(res.body.user.id);
    const profileId = role === 'CUSTOMER' ? res.body.user.customerProfile.id : res.body.user.providerProfile.id;
    return { token: res.body.accessToken, userId: res.body.user.id, profileId };
  };
  const savedName = async (s: Session) =>
    (await prisma.providerProfile.findUniqueOrThrow({ where: { id: s.profileId } })).ownerName;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    const user = await prisma.user.create({
      data: {
        email: `e2e-approval-admin-${suffix}@example.com`, phone: newPhone(), passwordHash: '',
        role: 'ADMIN', phoneVerified: true, totpEnabledAt: new Date(),
      },
    });
    users.push(user.id);
    const token = await app.get(JwtService).signAsync(
      { sub: user.id, email: user.email, phone: user.phone, role: 'ADMIN' },
      { secret: env.JWT_ACCESS_SECRET, expiresIn: '10m' },
    );
    admin = { Authorization: `Bearer ${token}` };
  });

  afterAll(async () => {
    const owned = { customer: { userId: { in: users } } };
    await prisma.driverBooking.deleteMany({ where: owned }).catch(() => undefined);
    await prisma.sparePartOrder.deleteMany({ where: owned }).catch(() => undefined);
    await prisma.booking.deleteMany({ where: owned }).catch(() => undefined);
    for (const userId of users) {
      await prisma.outboxEvent.deleteMany({ where: { payload: { path: ['userId'], equals: userId } } }).catch(() => undefined);
    }
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  describe("the owner's name", () => {
    it('is saved at sign-up, and shown to the admin and to the business itself', async () => {
      const garage = await signUp('PROVIDER');
      expect(await savedName(garage)).toBe(OWNER);
      expect(await savedName(await signUp('BOTH'))).toBe(OWNER);
      const detail = await http().get(`${API}/admin/providers/${garage.profileId}`).set(admin);
      expect(detail.body.ownerName).toBe(OWNER);
      const mine = await http().get(`${API}/providers/me`).set(as(garage));
      expect(mine.body.ownerName).toBe(OWNER);
    });

    it.each([
      ['both names', { firstName: undefined, lastName: undefined }],
      ['the last name', { lastName: undefined }],
      ['real names (only spaces)', { firstName: ' ', lastName: ' ' }],
    ])('is empty when sign-up came without %s, never "Customer User"', async (_what, names) => {
      expect(await savedName(await signUp('PROVIDER', names))).toBeNull();
    });

    it('never reaches a customer, and the business never sees the admin note', async () => {
      const customer = await signUp('CUSTOMER');
      const garage = await signUp('PROVIDER');
      const dealer = await signUp('PROVIDER', { providerType: 'PARTS_DEALER' });
      const driver = await signUp('PROVIDER', { providerType: 'DRIVER' });
      await prisma.providerProfile.updateMany({
        where: { id: { in: [garage.profileId, dealer.profileId, driver.profileId] } },
        data: { verificationStatus: 'VERIFIED', auditorNotes: NOTE, verifiedBy: REVIEWER, verificationDocuments: { file: DOCUMENT } },
      });
      const all = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startMinute: 0, endMinute: 1440 }));
      const driverProfile = { isOnline: true, hourlyRate: 200, dailyRate: 1500, availability: { create: all } };
      await prisma.driverProfile.upsert({
        where: { providerId: driver.profileId },
        create: { providerId: driver.profileId, ...driverProfile },
        update: driverProfile,
      });

      const forCustomer: Record<string, unknown> = {};
      const forBusiness: Record<string, unknown> = {};
      const keep = (into: Record<string, unknown>, name: string, res: request.Response) => {
        if (res.status >= 300) throw new Error(`${name}: ${res.status} ${JSON.stringify(res.body)}`);
        into[name] = res.body;
        return res.body;
      };
      const get = async (name: string, path: string) =>
        keep(forCustomer, name, await http().get(`${API}${path}`).set(as(customer)));

      const vehicle = await http().post(`${API}/customers/me/vehicles`).set(as(customer))
        .send({ make: 'Honda', model: 'City', year: 2022, registrationNumber: `TS08AP${suffix.slice(-4)}`, fuelType: 'PETROL' });
      const req = await http().post(`${API}/damage-requests`).set(as(customer)).send({
        vehicleId: vehicle.body.id, category: 'REPAIR', title: 'Bumper crack', description: 'Cracked on the left',
        address: 'Madhapur', latitude: 17.43, longitude: 78.41, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
      });
      const quotes = `/damage-requests/${req.body.id}/quotations`;
      const quote = keep(forBusiness, 'send quote', await http().post(`${API}${quotes}`).set(as(garage))
        .send({ partsCost: 2000, labourCost: 800, warrantyDays: 30, etaDescription: '2 days' }));
      keep(forBusiness, 'own quote', await http().get(`${API}${quotes}`).set(as(garage)));
      await get('quotes', quotes);
      await get('request', `/damage-requests/${req.body.id}`);
      await get('requests', '/damage-requests/my');
      const job = keep(forCustomer, 'accept', await http().post(`${API}/quotations/${quote.id}/accept`).set(as(customer)).send({}));
      await get('booking', `/bookings/${job.id}`);
      await get('bookings', '/bookings');
      await get('chats', '/chat/threads');
      for (const path of [`/damage-requests/${req.body.id}`, `/bookings/${job.id}`, '/auth/me', '/providers/me']) {
        keep(forBusiness, path, await http().get(`${API}${path}`).set(as(garage)));
      }
      keep(forCustomer, 'open chat', await http().post(`${API}/chat/threads`).set(as(customer)).send({ providerId: garage.profileId }));
      await get('public profile', `/providers/${garage.profileId}`);
      await get('reviews', `/providers/${garage.profileId}/reviews`);

      const part = await http().post(`${API}/spare-parts`).set(as(dealer))
        .send({ name: 'Headlamp', partNumber: `APPR-${suffix}`, condition: 'OEM', price: 3500, stockQuantity: 3 });
      await get('parts', `/spare-parts?search=APPR-${suffix}`);
      await get('part', `/spare-parts/${part.body.id}`);
      const order = keep(forCustomer, 'order', await http().post(`${API}/spare-parts/${part.body.id}/orders`).set(as(customer)).send({
        quantity: 1, shippingName: 'Priya Rao', shippingPhone: '+919876543210', shippingAddress: 'Road 3', shippingCity: 'Hyderabad', shippingPincode: '500033',
      }));
      await get('order page', `/spare-parts/orders/${order.orderId}`);
      await get('orders', '/spare-parts/orders/my');

      const startAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
      const drivers = await get('drivers', `/driver-go/drivers?startAt=${startAt}&durationHours=2`);
      expect(JSON.stringify(drivers)).toContain(driver.profileId); // the list really had our driver in it
      const trip = keep(forCustomer, 'book driver', await http().post(`${API}/driver-go/bookings`).set(as(customer)).send({
        driverId: driver.profileId, vehicleId: vehicle.body.id, engagement: 'HOURLY', durationHours: 2, startAt,
        pickupAddress: 'Madhapur', pickupLatitude: 17.44, pickupLongitude: 78.39,
      }));
      await get('trip', `/driver-go/bookings/${trip.id}`);
      await get('trips', '/driver-go/bookings');

      const showing = (from: Record<string, unknown>, text: string) =>
        Object.entries(from).filter(([, body]) => JSON.stringify(body).includes(text)).map(([name]) => name);
      expect(showing(forCustomer, 'Ownerfirst')).toEqual([]);
      for (const secret of [NOTE, REVIEWER, DOCUMENT]) {
        expect(showing(forCustomer, secret)).toEqual([]);
        expect(showing(forBusiness, secret)).toEqual([]);
      }
    });

    it('is cleared when the business deletes its account', async () => {
      const garage = await signUp('PROVIDER');
      expect((await http().delete(`${API}/auth/me`).set(as(garage))).status).toBe(200);
      expect(await savedName(garage)).toBeNull();
    });
  });

  describe('the alert when the admin decides', () => {
    /** Straight to the service: the route allows only a few sign-ups a minute from one address. */
    const garageWith = async (verificationStatus: string): Promise<Session> => {
      const phone = newPhone();
      const { user, accessToken } = (await app.get(AuthService).register({
        email: `e2e-approval-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone),
        password: 'Approve12345!', role: 'PROVIDER', firstName: 'Ownerfirst', lastName: 'Ownerlast',
        providerType: 'GARAGE', businessName: `Approval Garage ${seq}`, address: 'Madhapur', latitude: 17.44, longitude: 78.39,
      } as never)) as { accessToken: string; user: any };
      users.push(user.id);
      const profileId = user.providerProfile.id;
      await prisma.providerProfile.update({ where: { id: profileId }, data: { verificationStatus: verificationStatus as never } });
      return { token: accessToken, userId: user.id, profileId };
    };
    const decide = async (garage: Session, status: string) => {
      const detail = await http().get(`${API}/admin/providers/${garage.profileId}`).set(admin);
      return http().patch(`${API}/admin/providers/${garage.profileId}/verify`).set(admin)
        .send({ status, auditorNotes: NOTE, documentsVersion: detail.body.documentsVersion });
    };
    const alerts = async (garage: Session) =>
      (await prisma.outboxEvent.findMany({
        where: { payload: { path: ['userId'], equals: garage.userId } }, orderBy: { createdAt: 'asc' },
      })).map(({ type, payload }) => ({ type, ...(payload as { title: string; body: string; data: object }) }));
    const approved = { type: 'PROVIDER_APPROVED', audience: 'provider', route: '/verification' };
    const rejected = { type: 'PROVIDER_REJECTED', audience: 'provider', route: '/verification' };

    it.each([
      ['PENDING', 'VERIFIED', 'provider.approved', 'Your business is approved', 'You can now take work on Weyro.', approved],
      ['REJECTED', 'VERIFIED', 'provider.approved', 'Your business is approved', 'You can now take work on Weyro.', approved],
      ['SUSPENDED', 'VERIFIED', 'provider.approved', 'Your account is active again', 'You can take work on Weyro again.', approved],
      ['PENDING', 'REJECTED', 'provider.rejected', 'Your documents were not approved', 'Open Weyro to send new documents on WhatsApp.', rejected],
      ['VERIFIED', 'REJECTED', 'provider.rejected', 'Your documents were not approved', 'Open Weyro to send new documents on WhatsApp.', rejected],
    ])('%s to %s: one alert, without the admin note', async (from, to, type, title, body, data) => {
      const garage = await garageWith(from);
      expect((await decide(garage, to)).status).toBe(200); // with nothing uploaded in the app
      const sent = await alerts(garage);
      expect(sent).toEqual([{ type, userId: garage.userId, title, body, data }]);
      expect(JSON.stringify(sent)).not.toContain(NOTE);
      // Deciding the same thing again tells nobody anything new.
      expect((await decide(garage, to)).status).toBe(200);
      expect(await alerts(garage)).toHaveLength(1);
    });

    it('two admins deciding at the same moment send one alert, and the record shows the real old status', async () => {
      const garage = await garageWith('PENDING');
      const both = await prisma.$transaction(async (tx) => {
        // Holding the row makes both decisions start before either is saved.
        await tx.$executeRaw`SELECT 1 FROM "provider_profiles" WHERE "id" = ${garage.profileId} FOR UPDATE`;
        const decisions = [decide(garage, 'REJECTED'), decide(garage, 'REJECTED')];
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return { decisions };
      }, { timeout: 10_000 });
      expect((await Promise.all(both.decisions)).map((res) => res.status)).toEqual([200, 200]);
      expect(await alerts(garage)).toHaveLength(1);
      const records = await prisma.auditLog.findMany({ where: { entityId: garage.profileId, action: 'provider.verify' } });
      expect(records.map((row) => (row.oldValues as { status: string }).status).sort()).toEqual(['PENDING', 'REJECTED']);
    });

    it('an old screen cannot undo a suspension; opening the business again can', async () => {
      const garage = await garageWith('PENDING');
      const seen = await http().get(`${API}/admin/providers/${garage.profileId}`).set(admin);
      expect((await decide(garage, 'SUSPENDED')).status).toBe(200);
      const late = await http().patch(`${API}/admin/providers/${garage.profileId}/verify`).set(admin)
        .send({ status: 'VERIFIED', documentsVersion: seen.body.documentsVersion });
      expect(late.status).toBe(409);
      expect((await decide(garage, 'REJECTED')).status).toBe(409); // would lift it just the same
      const now = await prisma.providerProfile.findUniqueOrThrow({ where: { id: garage.profileId } });
      expect(now.verificationStatus).toBe('SUSPENDED');
      expect(await alerts(garage)).toEqual([]);
      expect((await decide(garage, 'VERIFIED')).status).toBe(200);
    });

    it('suspending sends the business nothing', async () => {
      const garage = await garageWith('VERIFIED');
      expect((await decide(garage, 'SUSPENDED')).status).toBe(200);
      expect(await alerts(garage)).toEqual([]);
    });
  });
});
