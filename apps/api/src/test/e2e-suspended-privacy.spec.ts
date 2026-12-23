/**
 * H2: a suspended business can still log in (decision 2026-11-29) but no longer sees customer
 * details: job address, description, photos, name, buyer shipping details, chats. The customer's
 * own view is unchanged. Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { HIDDEN_WHILE_SUSPENDED } from '../common/guards/verified-provider.guard';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string };

describe('Suspended business sees no customer details (H2, Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];
  let customer: Session, garage: Session, dealer: Session;
  let bookingId: string, threadId: string, orderId: string;
  const ADDRESS = 'Flat 12, Road 3, Jubilee Hills';

  const register = async (role: 'CUSTOMER' | 'PROVIDER', providerType?: 'GARAGE' | 'PARTS_DEALER'): Promise<Session> => {
    const phone = `+9176${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-susp-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone),
      password: 'Suspend123!', role, firstName: 'Priya', lastName: 'Rao',
      ...(providerType ? { providerType, businessName: `Susp ${providerType} ${seq}`, address: 'Madhapur', latitude: 17.44, longitude: 78.39 } : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (providerType) await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });
  const suspend = (s: Session) => prisma.providerProfile.update({ where: { id: s.profileId }, data: { verificationStatus: 'SUSPENDED' } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    customer = await register('CUSTOMER');
    garage = await register('PROVIDER', 'GARAGE');
    dealer = await register('PROVIDER', 'PARTS_DEALER');

    const vehicle = await http().post(`${API}/customers/me/vehicles`).set(as(customer))
      .send({ make: 'Honda', model: 'City', year: 2022, registrationNumber: `TS08SP${suffix.slice(-4)}`, fuelType: 'PETROL' });
    const req = await http().post(`${API}/damage-requests`).set(as(customer)).send({
      vehicleId: vehicle.body.id, category: 'REPAIR', title: 'Bumper crack', description: 'Call me on my other number',
      address: ADDRESS, latitude: 17.43, longitude: 78.41, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(req.status).toBe(201);
    requestIds.push(req.body.id);
    const quote = await http().post(`${API}/damage-requests/${req.body.id}/quotations`).set(as(garage))
      .send({ partsCost: 2000, labourCost: 800, warrantyDays: 30, etaDescription: '2 days' });
    const accepted = await http().post(`${API}/quotations/${quote.body.id}/accept`).set(as(customer)).send({});
    expect(accepted.status).toBe(201);
    bookingId = accepted.body.id;
    const threads = await http().get(`${API}/chat/threads`).set(as(customer));
    threadId = (threads.body.items ?? threads.body).find((t: { requestId: string }) => t.requestId === req.body.id).id;

    const part = await http().post(`${API}/spare-parts`).set(as(dealer))
      .send({ name: 'Headlamp', partNumber: `SUSP-${suffix}`, condition: 'OEM', price: 3500, stockQuantity: 3 });
    const order = await http().post(`${API}/spare-parts/${part.body.id}/orders`).set(as(customer)).send({
      quantity: 1, shippingName: 'Priya Rao', shippingPhone: '+919876543210', shippingAddress: ADDRESS, shippingCity: 'Hyderabad', shippingPincode: '500033',
    });
    expect(order.status).toBe(201);
    orderId = order.body.orderId;

    await suspend(garage);
    await suspend(dealer);
  });

  afterAll(async () => {
    for (const requestId of requestIds) {
      await prisma.outboxEvent.deleteMany({ where: { payload: { path: ['data', 'requestId'], equals: requestId } } }).catch(() => undefined);
    }
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  it('garage: booking still listed (to cancel), customer details hidden', async () => {
    const one = await http().get(`${API}/bookings/${bookingId}`).set(as(garage));
    expect(one.status).toBe(200);
    expect(one.body.status).toBeTruthy();
    expect(one.body.customer).toMatchObject({ firstName: 'Customer', lastName: '' });
    expect(one.body.quotation.request).toMatchObject({ address: HIDDEN_WHILE_SUSPENDED, description: HIDDEN_WHILE_SUSPENDED, latitude: null, longitude: null, media: [] });
    expect(JSON.stringify(one.body)).not.toContain('Jubilee Hills');

    const list = await http().get(`${API}/bookings`).set(as(garage));
    const mine = list.body.items.find((b: { id: string }) => b.id === bookingId);
    expect(mine.quotation.request.address).toBe(HIDDEN_WHILE_SUSPENDED);
    expect(JSON.stringify(list.body)).not.toContain('Jubilee Hills');
  });

  it('garage: dashboard and quote list hide customer details too', async () => {
    const dash = await http().get(`${API}/providers/me/dashboard`).set(as(garage));
    expect(dash.status).toBe(200);
    const recent = dash.body.jobs.recent.find((b: { id: string }) => b.id === bookingId);
    expect(recent.customer).toMatchObject({ firstName: 'Customer', lastName: '' });
    expect(recent.request.address).toBe(HIDDEN_WHILE_SUSPENDED);
    expect(JSON.stringify(dash.body)).not.toContain('Jubilee Hills');

    const quotes = await http().get(`${API}/quotations/my`).set(as(garage));
    expect(quotes.status).toBe(200);
    expect(quotes.body.items[0].request).toMatchObject({ address: HIDDEN_WHILE_SUSPENDED, description: HIDDEN_WHILE_SUSPENDED, media: [] });
    expect(JSON.stringify(quotes.body)).not.toContain('Jubilee Hills');
  });

  it('garage: cannot edit its public page or share live location', async () => {
    const edit = await http().patch(`${API}/providers/me`).set(as(garage)).send({ isAvailable: true });
    expect(edit.status).toBe(403);
    const loc = await http().patch(`${API}/bookings/${bookingId}/location`).set(as(garage)).send({ latitude: 17.41, longitude: 78.44 });
    expect(loc.status).toBe(403);
  });

  it('garage: re-sending the current job status is refused and shows no customer details', async () => {
    const current = (await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).status;
    const res = await http().patch(`${API}/bookings/${bookingId}/status`).set(as(garage)).send({ status: current });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain('Jubilee Hills');
  });

  it('garage: chats are gone', async () => {
    const threads = await http().get(`${API}/chat/threads`).set(as(garage));
    expect(threads.status).toBe(200);
    expect(threads.body.items ?? threads.body).toHaveLength(0);
    expect((await http().get(`${API}/chat/threads/${threadId}/messages`).set(as(garage))).status).toBe(403);
  });

  it('dealer: orders still listed, buyer details hidden', async () => {
    const list = await http().get(`${API}/spare-parts/orders/dealer`).set(as(dealer));
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain('Jubilee Hills');
    expect(list.body.items[0]).toMatchObject({ shippingAddress: HIDDEN_WHILE_SUSPENDED, customer: { firstName: 'Customer' } });
    const one = await http().get(`${API}/spare-parts/orders/${orderId}`).set(as(dealer));
    expect(one.status).toBe(200);
    expect(JSON.stringify(one.body)).not.toMatch(/Jubilee Hills|9876543210|Priya/);
  });

  it('customer still sees everything', async () => {
    const one = await http().get(`${API}/bookings/${bookingId}`).set(as(customer));
    expect(one.body.quotation.request.address).toBe(ADDRESS);
    expect((await http().get(`${API}/chat/threads/${threadId}/messages`).set(as(customer))).status).toBe(200);
    const order = await http().get(`${API}/spare-parts/orders/${orderId}`).set(as(customer));
    expect(order.body.shippingAddress).toBe(ADDRESS);
  });

  it('after reinstatement the garage sees details again', async () => {
    await prisma.providerProfile.update({ where: { id: garage.profileId }, data: { verificationStatus: 'VERIFIED' } });
    const one = await http().get(`${API}/bookings/${bookingId}`).set(as(garage));
    expect(one.body.quotation.request.address).toBe(ADDRESS);
  });

  // Last: it cancels the booking. Cancelling is the one move a suspended business may still make.
  it('garage: cancelling while suspended answers without customer details', async () => {
    await suspend(garage);
    const res = await http().patch(`${API}/bookings/${bookingId}/status`).set(as(garage)).send({ status: 'CANCELLED' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('CANCELLED');
    expect(res.body.customer).toMatchObject({ firstName: 'Customer', lastName: '' });
    expect(JSON.stringify(res.body)).not.toContain('Jubilee Hills');
  });
});
