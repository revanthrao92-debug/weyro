/**
 * Cross-user access (IDOR): records owned by one customer / garage / dealer are tried by OTHER
 * accounts of the same kind through every non-admin route that takes an id (or a booking id in the
 * body). Every attempt must be refused (403/404) and must change nothing. Real app + database.
 * Excluded from `npm test`; run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string };

describe('Cross-user access is refused (IDOR, Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];

  // Owners and outsiders.
  let owner: Session, garage: Session, dealer: Session;
  let otherCustomer: Session, otherGarage: Session, otherDealer: Session;
  // The owners' records.
  const ids: Record<string, string> = {};

  const register = async (role: 'CUSTOMER' | 'PROVIDER', providerType?: 'GARAGE' | 'PARTS_DEALER'): Promise<Session> => {
    const phone = `+9173${suffix}${String(seq++).padStart(1, '0')}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-idor-${suffix}-${seq}@example.com`,
      phone,
      otpCode: await seedRegisterOtp(prisma, phone),
      password: 'IdorTest123!',
      role,
      firstName: 'Idor',
      lastName: String(seq),
      ...(providerType
        ? { providerType, businessName: `IDOR ${providerType} ${seq}`, address: 'Indiranagar, Bengaluru', latitude: 12.9716, longitude: 77.5946 }
        : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (providerType) {
      await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    }
    return {
      token: res.accessToken,
      userId: res.user.id,
      profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id,
    };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);

    owner = await register('CUSTOMER');
    otherCustomer = await register('CUSTOMER');
    garage = await register('PROVIDER', 'GARAGE');
    otherGarage = await register('PROVIDER', 'GARAGE');
    dealer = await register('PROVIDER', 'PARTS_DEALER');
    otherDealer = await register('PROVIDER', 'PARTS_DEALER');

    const vehicle = await http().post(`${API}/customers/me/vehicles`).set(as(owner))
      .send({ make: 'Hyundai', model: 'i20', year: 2021, registrationNumber: `KA01ID${suffix.slice(-4)}`, fuelType: 'PETROL' });
    expect(vehicle.status).toBe(201);
    ids.vehicle = vehicle.body.id;

    const newRequest = async (title: string) => {
      const res = await http().post(`${API}/damage-requests`).set(as(owner)).send({
        vehicleId: ids.vehicle, category: 'REPAIR', title, description: 'Scratch on the rear door, needs repaint',
        address: 'Indiranagar, Bengaluru', latitude: 12.9716, longitude: 77.5946, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
      });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };
    const quote = async (requestId: string) => {
      const res = await http().post(`${API}/damage-requests/${requestId}/quotations`).set(as(garage))
        .send({ partsCost: 1000, labourCost: 500, warrantyDays: 30, etaDescription: '1 day' });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };

    // A booked job (with its chat), and an open request with a pending quote.
    ids.bookedRequest = await newRequest('IDOR booked job');
    ids.acceptedQuote = await quote(ids.bookedRequest);
    const accepted = await http().post(`${API}/quotations/${ids.acceptedQuote}/accept`).set(as(owner)).send({});
    expect(accepted.status).toBe(201);
    ids.booking = accepted.body.id;
    const threads = await http().get(`${API}/chat/threads`).set(as(owner));
    ids.thread = (Array.isArray(threads.body) ? threads.body : threads.body.items).find(
      (t: { requestId: string }) => t.requestId === ids.bookedRequest,
    ).id;
    ids.openRequest = await newRequest('IDOR open request');
    ids.pendingQuote = await quote(ids.openRequest);

    ids.notification = (await prisma.notification.create({ data: { userId: owner.userId, title: 'Private', body: 'For the owner only' } })).id;

    const part = await http().post(`${API}/spare-parts`).set(as(dealer))
      .send({ name: 'IDOR Brake Pads', partNumber: `IDOR-${suffix}`, condition: 'OEM', price: 900, stockQuantity: 5 });
    expect(part.status).toBe(201);
    ids.part = part.body.id;
    const order = await http().post(`${API}/spare-parts/${ids.part}/orders`).set(as(owner)).send({ quantity: 1 });
    expect(order.status).toBe(201);
    ids.order = order.body.orderId;
    ids.razorpayOrder = order.body.razorpayOrderId;
  });

  afterAll(async () => {
    // The requests pinged nearby garages: remove those pings too, or other suites' drains see them.
    for (const requestId of [ids.bookedRequest, ids.openRequest].filter(Boolean)) {
      await prisma.outboxEvent
        .deleteMany({ where: { payload: { path: ['data', 'requestId'], equals: requestId } } })
        .catch(() => undefined);
    }
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  /** [label, who, method, path, body] — every one must be refused. */
  const attempts = (): [string, Session, 'get' | 'post' | 'patch' | 'delete', string, object?][] => [
    // Another customer
    ['read request', otherCustomer, 'get', `/damage-requests/${ids.openRequest}`],
    ['cancel request', otherCustomer, 'post', `/damage-requests/${ids.openRequest}/cancel`, {}],
    ['list its quotes', otherCustomer, 'get', `/damage-requests/${ids.openRequest}/quotations`],
    ['accept its quote', otherCustomer, 'post', `/quotations/${ids.pendingQuote}/accept`, {}],
    ['read booking', otherCustomer, 'get', `/bookings/${ids.booking}`],
    ['track booking', otherCustomer, 'get', `/bookings/${ids.booking}/tracking`],
    ['change booking status', otherCustomer, 'patch', `/bookings/${ids.booking}/status`, { status: 'CANCELLED' }],
    ['review booking', otherCustomer, 'post', `/bookings/${ids.booking}/reviews`, { rating: 1, comment: 'not mine' }],
    ['pay for booking', otherCustomer, 'post', '/payments/create-order', { bookingId: ids.booking }],
    ['read chat', otherCustomer, 'get', `/chat/threads/${ids.thread}/messages`],
    ['write in chat', otherCustomer, 'post', `/chat/threads/${ids.thread}/messages`, { content: 'hello' }],
    ['mark chat read', otherCustomer, 'patch', `/chat/threads/${ids.thread}/read`, {}],
    ['edit vehicle', otherCustomer, 'patch', `/customers/me/vehicles/${ids.vehicle}`, { color: 'Pink' }],
    ['delete vehicle', otherCustomer, 'delete', `/customers/me/vehicles/${ids.vehicle}`],
    ['read part order', otherCustomer, 'get', `/spare-parts/orders/${ids.order}`],
    ['cancel part order', otherCustomer, 'post', `/spare-parts/orders/${ids.order}/cancel`, {}],
    ['verify part order', otherCustomer, 'post', `/spare-parts/orders/${ids.order}/verify`,
      { razorpayOrderId: ids.razorpayOrder, razorpayPaymentId: 'pay_x', razorpaySignature: 'forged-signature-0000' }],
    // Another garage
    ['edit quote', otherGarage, 'patch', `/quotations/${ids.pendingQuote}`, { labourCost: 1 }],
    ['withdraw quote', otherGarage, 'post', `/quotations/${ids.pendingQuote}/withdraw`, {}],
    ['read booking (garage)', otherGarage, 'get', `/bookings/${ids.booking}`],
    ['move booking', otherGarage, 'patch', `/bookings/${ids.booking}/status`, { status: 'PROVIDER_EN_ROUTE' }],
    ['send location', otherGarage, 'patch', `/bookings/${ids.booking}/location`, { latitude: 12.97, longitude: 77.59 }],
    ['read chat (garage)', otherGarage, 'get', `/chat/threads/${ids.thread}/messages`],
    ['write in chat (garage)', otherGarage, 'post', `/chat/threads/${ids.thread}/messages`, { content: 'hi' }],
    // Another dealer
    ['edit part', otherDealer, 'patch', `/spare-parts/${ids.part}`, { price: 1 }],
    ['delete part', otherDealer, 'delete', `/spare-parts/${ids.part}`],
    ['read own-listing view', otherDealer, 'get', `/spare-parts/mine/${ids.part}`],
    ['fulfil part order', otherDealer, 'patch', `/spare-parts/orders/${ids.order}/fulfillment`, { status: 'SHIPPED' }],
  ];

  it('the owners themselves can open the same records (so the paths are real)', async () => {
    const checks: [Session, string][] = [
      [owner, `/damage-requests/${ids.openRequest}`],
      [owner, `/damage-requests/${ids.openRequest}/quotations`],
      [owner, `/bookings/${ids.booking}`],
      [garage, `/bookings/${ids.booking}`],
      [owner, `/chat/threads/${ids.thread}/messages`],
      [garage, `/chat/threads/${ids.thread}/messages`],
      [owner, `/spare-parts/orders/${ids.order}`],
      [dealer, `/spare-parts/mine/${ids.part}`],
    ];
    const failed: string[] = [];
    for (const [who, path] of checks) {
      const res = await http().get(API + path).set(as(who));
      if (res.status !== 200) failed.push(`${path} -> ${res.status}`);
    }
    expect(failed).toEqual([]);
  });

  it('refuses every attempt with 403 or 404', async () => {
    const results: string[] = [];
    for (const [label, who, method, path, body] of attempts()) {
      let call = http()[method](API + path).set(as(who));
      if (body) call = call.send(body);
      const res = await call;
      if (![403, 404].includes(res.status)) results.push(`${label}: ${method.toUpperCase()} ${path} -> ${res.status}`);
    }
    expect(results).toEqual([]);
  });

  it('…and none of them changed anything', async () => {
    const [req, booking, quoteRow, vehicle, part, order, note, messages] = await Promise.all([
      prisma.serviceRequest.findUniqueOrThrow({ where: { id: ids.openRequest } }),
      prisma.booking.findUniqueOrThrow({ where: { id: ids.booking } }),
      prisma.quotation.findUniqueOrThrow({ where: { id: ids.pendingQuote } }),
      prisma.vehicle.findUniqueOrThrow({ where: { id: ids.vehicle } }),
      prisma.sparePart.findUniqueOrThrow({ where: { id: ids.part } }),
      prisma.sparePartOrder.findUniqueOrThrow({ where: { id: ids.order } }),
      prisma.notification.findUniqueOrThrow({ where: { id: ids.notification } }),
      prisma.message.count({ where: { threadId: ids.thread, content: { in: ['hello', 'hi'] } } }),
    ]);
    expect(req.status).not.toBe('CANCELLED');
    expect(booking.status).toBe('CONFIRMED');
    expect(quoteRow.status).toBe('PENDING');
    expect(Number(quoteRow.labourCost)).toBe(500);
    expect(vehicle.deletedAt).toBeNull();
    expect(vehicle.color).not.toBe('Pink');
    expect(Number(part.price)).toBe(900);
    expect(part.deletedAt).toBeNull();
    expect(order.status).not.toBe('CANCELLED');
    expect(note.readAt).toBeNull();
    expect(messages).toBe(0);

    // Someone else's notification id: answered like any other, and nothing is marked read.
    const read = await http().patch(`${API}/notifications/${ids.notification}/read`).set(as(otherCustomer));
    expect([200, 403, 404]).toContain(read.status);
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: ids.notification } })).readAt).toBeNull();
  });
});
