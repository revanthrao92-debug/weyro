/**
 * What a customer is told about a quote and booking is what the business really said: warranty 0 stays
 * 0, no invented part type or service mode, the drop-off address appears once booked (and only then),
 * and a parts order whose payment failed can still be cancelled. Real app + database.
 * Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string };

describe('Quotes and bookings tell the customer the truth (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  const GARAGE_ADDRESS = `Plot 9, Lane ${suffix}, Madhapur`;
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];
  let customer: Session, stranger: Session, garage: Session, tow: Session, dealer: Session;

  const register = async (providerType?: 'GARAGE' | 'TOWING' | 'PARTS_DEALER'): Promise<Session> => {
    const phone = `+9175${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-honest-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone),
      password: 'Honest123!', role: providerType ? 'PROVIDER' : 'CUSTOMER', firstName: 'Asha', lastName: 'Rao',
      ...(providerType
        ? {
            providerType, businessName: `Honest ${providerType} ${seq}`, address: GARAGE_ADDRESS, latitude: 17.44, longitude: 78.39,
            ...(providerType === 'TOWING' ? { towingVehicleTypes: ['ANY'] } : {}),
          }
        : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (providerType) await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

  const postRequest = async (category: string, extra: object = {}): Promise<string> => {
    const res = await http().post(`${API}/damage-requests`).set(as(customer)).send({
      category, title: `${category} job`, description: 'Honesty test job', address: 'Road 3, Jubilee Hills',
      latitude: 17.43, longitude: 78.41, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [], ...extra,
    });
    expect(res.status).toBe(201);
    requestIds.push(res.body.id);
    return res.body.id;
  };
  const quote = async (who: Session, requestId: string, extra: object): Promise<string> => {
    const res = await http().post(`${API}/damage-requests/${requestId}/quotations`).set(as(who))
      .send({ partsCost: 0, labourCost: 900, etaDescription: 'Tomorrow, 3 hours', ...extra });
    expect(res.status).toBe(201);
    return res.body.id;
  };
  /** The quote as the customer's compare-quotes page gets it. */
  const seenByCustomer = async (requestId: string) => {
    const res = await http().get(`${API}/damage-requests/${requestId}/quotations`).set(as(customer));
    expect(res.status).toBe(200);
    return res.body.items[0];
  };
  const accept = async (quotationId: string): Promise<string> => {
    const res = await http().post(`${API}/quotations/${quotationId}/accept`).set(as(customer)).send({});
    expect(res.status).toBe(201);
    return res.body.id;
  };
  const booking = (id: string, who: Session) => http().get(`${API}/bookings/${id}`).set(as(who));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    customer = await register();
    stranger = await register();
    garage = await register('GARAGE');
    tow = await register('TOWING');
    dealer = await register('PARTS_DEALER');
  });

  afterAll(async () => {
    await prisma.sparePartOrder.deleteMany({ where: { customerId: customer?.profileId } }).catch(() => undefined);
    await prisma.booking.deleteMany({ where: { requestId: { in: requestIds } } }).catch(() => undefined);
    await prisma.serviceRequest.deleteMany({ where: { id: { in: requestIds } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app?.close();
  });

  it('a repair quote with 0 days warranty shows 0, and nothing the garage did not say', async () => {
    const requestId = await postRequest('REPAIR');
    await quote(garage, requestId, { warrantyDays: 0 });
    expect(await seenByCustomer(requestId)).toMatchObject({ warrantyDays: 0, partCondition: null, deliveryMethod: null });
  });

  it('a warranty left out is no warranty; one that was given is kept', async () => {
    const left = await postRequest('REPAIR');
    await quote(garage, left, {});
    expect((await seenByCustomer(left)).warrantyDays).toBe(0);
    const given = await postRequest('REPAIR');
    await quote(garage, given, { warrantyDays: 45, deliveryMethod: 'ON_SITE_FITMENT' });
    expect(await seenByCustomer(given)).toMatchObject({ warrantyDays: 45, deliveryMethod: 'ON_SITE_FITMENT' });
  });

  it('an older app that sends a part type on a repair quote saves none, when sending or editing', async () => {
    const requestId = await postRequest('REPAIR');
    const id = await quote(garage, requestId, { warrantyDays: 0, partCondition: 'OEM' });
    expect((await seenByCustomer(requestId)).partCondition).toBeNull();
    const edit = await http().patch(`${API}/quotations/${id}`).set(as(garage)).send({ partCondition: 'OEM', labourCost: 950 });
    expect(edit.status).toBe(200);
    expect(await seenByCustomer(requestId)).toMatchObject({ partCondition: null, labourCost: '950', warrantyDays: 0 });
  });

  it('a tow quote promises no warranty and no part type', async () => {
    const requestId = await postRequest('TOWING', {
      dropoffAddress: 'Kukatpally', dropoffLatitude: 17.49, dropoffLongitude: 78.4, towingVehicleType: 'ANY',
    });
    await quote(tow, requestId, { labourCost: 0, warrantyDays: 0 });
    expect(await seenByCustomer(requestId)).toMatchObject({ warrantyDays: 0, partCondition: null });
  });

  it("a parts dealer's part type is still kept", async () => {
    const requestId = await postRequest('SPARE_PART');
    await quote(dealer, requestId, { partsCost: 500, warrantyDays: 10, partCondition: 'USED', deliveryMethod: 'PARTS_COURIER' });
    expect(await seenByCustomer(requestId)).toMatchObject({ partCondition: 'USED', warrantyDays: 10 });
  });

  it('drop-off: the customer gets the address once booked, on that booking only, and not after cancelling', async () => {
    const requestId = await postRequest('REPAIR');
    const quotationId = await quote(garage, requestId, { warrantyDays: 0, deliveryMethod: 'PICKUP' });
    expect(JSON.stringify(await seenByCustomer(requestId))).not.toContain(GARAGE_ADDRESS);

    const accepted = await http().post(`${API}/quotations/${quotationId}/accept`).set(as(customer)).send({});
    expect(accepted.status).toBe(201);
    const id = accepted.body.id;
    const list = await http().get(`${API}/bookings`).set(as(customer));
    expect(JSON.stringify([accepted.body, list.body])).not.toContain(GARAGE_ADDRESS);
    const mine = await booking(id, customer);
    expect(mine.body.dropOffAddress).toBe(GARAGE_ADDRESS);
    // Still none of the garage's other private details.
    expect(mine.body.provider).not.toHaveProperty('address');
    expect(mine.body.provider).not.toHaveProperty('phone');
    expect(mine.body.provider).not.toHaveProperty('latitude');
    expect((await booking(id, garage)).body).not.toHaveProperty('dropOffAddress');
    expect((await booking(id, stranger)).status).toBe(403);

    // A suspended garage can't start the job, so don't send the customer there.
    await prisma.providerProfile.update({ where: { id: garage.profileId }, data: { verificationStatus: 'SUSPENDED' } });
    expect((await booking(id, customer)).body).not.toHaveProperty('dropOffAddress');
    await prisma.providerProfile.update({ where: { id: garage.profileId }, data: { verificationStatus: 'VERIFIED' } });

    const cancelled = await http().patch(`${API}/bookings/${id}/status`).set(as(customer)).send({ status: 'CANCELLED' });
    expect(cancelled.status).toBe(200);
    expect(JSON.stringify((await booking(id, customer)).body)).not.toContain(GARAGE_ADDRESS);
  });

  it('home visit: the address stays private', async () => {
    const requestId = await postRequest('REPAIR');
    const id = await accept(await quote(garage, requestId, { warrantyDays: 0, deliveryMethod: 'ON_SITE_FITMENT' }));
    expect(JSON.stringify((await booking(id, customer)).body)).not.toContain(GARAGE_ADDRESS);
  });

  it("the booking page's Message button opens the job's own chat, not a second one", async () => {
    const requestId = await postRequest('REPAIR');
    await accept(await quote(garage, requestId, { warrantyDays: 0, deliveryMethod: 'PICKUP' }));
    const thread = await prisma.thread.findFirstOrThrow({ where: { requestId } });
    const res = await http().post(`${API}/chat/threads`).set(as(customer)).send({ providerId: garage.profileId, requestId });
    expect(res.status).toBe(201);
    expect(res.body.id).toBe(thread.id);
  });

  it('a parts order whose payment failed can be paid again or cancelled by its buyer only', async () => {
    const part = await prisma.sparePart.create({
      data: { providerId: dealer.profileId, name: 'Wiper', partNumber: `W-${suffix}`, condition: 'OEM', price: 300, stockQuantity: 5 },
    });
    const placed = await http().post(`${API}/spare-parts/${part.id}/orders`).set(as(customer)).send({ quantity: 1 });
    expect(placed.status).toBe(201);
    const orderId = placed.body.orderId;
    await prisma.sparePartOrder.update({ where: { id: orderId }, data: { status: 'FAILED' } });

    expect((await http().post(`${API}/payments/checkout`).set(as(customer)).send({ sparePartOrderId: orderId, returnUrl: 'weyro://payment-result' })).status).toBeLessThan(300);
    expect((await http().post(`${API}/spare-parts/orders/${orderId}/cancel`).set(as(stranger)).send({})).status).toBe(403);
    const res = await http().post(`${API}/spare-parts/orders/${orderId}/cancel`).set(as(customer)).send({});
    expect(res.status).toBeLessThan(300);
    expect((await prisma.sparePartOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('CANCELLED');
    expect((await prisma.sparePart.findUniqueOrThrow({ where: { id: part.id } })).stockQuantity).toBe(5);
  });
});
