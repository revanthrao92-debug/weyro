/**
 * Lifecycle audit Batch E (2026-12-22). Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { SparePartsService } from '../modules/spare-parts/spare-parts.service';
import { SafetyService } from '../modules/safety/safety.service';
import { BookingsService } from '../modules/quotations/bookings.service';
import { NotificationsService } from '../modules/notifications/notifications.service';
import { OutboxService } from '../modules/notifications/outbox.service';
import { blockPairKey } from '../common/safety/blocks';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string; phone: string };

describe('Lifecycle audit Batch E (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];

  const register = async (role: 'CUSTOMER' | 'PROVIDER', providerType = 'GARAGE'): Promise<Session> => {
    const phone = `+9175${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-batche-${suffix}-${seq++}@example.com`,
      phone,
      otpCode: await seedRegisterOtp(prisma, phone),
      password: 'BatchE12345!',
      role,
      firstName: 'Batch',
      lastName: 'Etest',
      ...(role === 'PROVIDER'
        ? { providerType, businessName: `BatchE Biz ${seq}`, address: 'Madhapur, Hyderabad', latitude: 17.44, longitude: 78.39 }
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
      .send({ make: 'Maruti', model: 'Swift', year: 2020, registrationNumber: `TS09BE${String(seq++).padStart(4, '0')}`, fuelType: 'PETROL' });
    expect(vehicle.status).toBe(201);
    const res = await http().post(`${API}/damage-requests`).set(as(owner)).send({
      vehicleId: vehicle.body.id, category: 'REPAIR', title: 'Dent on door', description: 'Dent near Flat 4B, Road No. 36',
      address: 'Flat 4B, Road No. 36, Jubilee Hills', latitude: 17.43, longitude: 78.41, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(res.status).toBe(201);
    requestIds.push(res.body.id);
    return res.body.id as string;
  };

  const quote = (garage: Session, requestId: string) =>
    http().post(`${API}/damage-requests/${requestId}/quotations`).set(as(garage))
      .send({ partsCost: 1000, labourCost: 500, warrantyDays: 30, etaDescription: '1 day', notes: 'Can start tomorrow' });

  /** A booking between the two, accepted through the API. */
  const booking = async (customer: Session, garage: Session) => {
    const requestId = await newRequest(customer);
    const q = await quote(garage, requestId);
    expect(q.status).toBe(201);
    const accepted = await http().post(`${API}/quotations/${q.body.id}/accept`).set(as(customer)).send({});
    expect(accepted.status).toBe(201);
    const row = await prisma.booking.findFirstOrThrow({ where: { quotationId: q.body.id } });
    return { requestId, quotationId: q.body.id as string, bookingId: row.id };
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
    // Reports have no foreign key to the user; left OPEN they would push other suites' reports out of the oldest-100 list.
    await prisma.contentReport.deleteMany({ where: { reporterId: { in: users } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  it('#9: deleting the account clears location, free text and job notes on finished work', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const { requestId, bookingId } = await booking(customer, garage);
    // Finished job: the notes and a towing drop-off point name and locate the person.
    await prisma.booking.update({ where: { id: bookingId }, data: { status: 'COMPLETED', completionNotes: 'Deliver to Flat 4B, Road No. 36' } });
    await prisma.serviceRequest.update({
      where: { id: requestId },
      data: { status: 'COMPLETED', dropoffAddress: 'Plot 7, Kondapur', dropoffLatitude: 17.46, dropoffLongitude: 78.36 },
    });

    expect((await http().delete(`${API}/auth/me`).set(as(customer))).status).toBe(200);

    const req = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: requestId } });
    expect(req).toMatchObject({
      title: 'Deleted', address: 'Deleted', description: 'Deleted', latitude: 0, longitude: 0,
      dropoffAddress: null, dropoffLatitude: null, dropoffLongitude: null,
    });
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).completionNotes).toBeNull();
  });

  it('#15: deleting the account cancels unpaid parts orders, so an old payment link cannot settle them', async () => {
    const customer = await register('CUSTOMER');
    const dealer = await register('PROVIDER', 'PARTS_DEALER');
    const part = await prisma.sparePart.create({
      data: { providerId: dealer.profileId, name: 'Brake pad set', partNumber: `BP-${suffix}`, price: 1200, stockQuantity: 5 },
    });
    const order = await prisma.sparePartOrder.create({
      data: { sparePartId: part.id, providerId: dealer.profileId, customerId: customer.profileId, unitPrice: 1200, totalAmount: 1200, gatewayOrderId: `order_be_${suffix}` },
    });

    expect((await http().delete(`${API}/auth/me`).set(as(customer))).status).toBe(200);

    expect(await prisma.sparePartOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: 'CANCELLED', fulfillmentStatus: 'CANCELLED' });
    // What the checkout callback calls with the signed link's claims:
    await expect(
      app.get(SparePartsService).verifyOrderPayment(order.id, customer.profileId, {
        razorpayOrderId: `order_be_${suffix}`, razorpayPaymentId: 'pay_mock_be', razorpaySignature: 'mock_signature',
      }),
    ).rejects.toThrow('Order is no longer payable');
    expect((await prisma.sparePart.findUniqueOrThrow({ where: { id: part.id } })).stockQuantity).toBe(5);
  });
  it('#18: a review removed by moderation is blanked and no longer returned on the booking, for either side', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const { bookingId } = await booking(customer, garage);
    await prisma.booking.update({ where: { id: bookingId }, data: { status: 'COMPLETED' } });
    const review = await prisma.review.create({
      data: { bookingId, customerId: customer.profileId, providerId: garage.profileId, rating: 1, comment: 'Rude staff, call 98480 22338' },
    });
    const report = await prisma.contentReport.create({
      data: { reporterId: garage.userId, targetType: 'REVIEW', targetId: review.id, reason: 'ABUSE' },
    });

    await app.get(SafetyService).resolve(garage.userId, report.id, { action: 'REMOVE_CONTENT' } as never);

    expect(await prisma.review.findUniqueOrThrow({ where: { id: review.id } })).toMatchObject({ status: 'REMOVED', comment: null });
    for (const who of [customer, garage]) {
      const detail = await http().get(`${API}/bookings/${bookingId}`).set(as(who));
      expect(detail.status).toBe(200);
      expect(detail.body.review).toBeNull();
      const list = await http().get(`${API}/bookings`).set(as(who));
      const row = (list.body.items ?? list.body.data ?? list.body).find((b: { id: string }) => b.id === bookingId);
      expect(row.review ?? null).toBeNull();
    }
  });

  it('#18: an older removed review that still has its comment is hidden too', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const { bookingId } = await booking(customer, garage);
    await prisma.review.create({
      data: { bookingId, customerId: customer.profileId, providerId: garage.profileId, rating: 2, comment: 'old text', status: 'REMOVED' },
    });
    const detail = await http().get(`${API}/bookings/${bookingId}`).set(as(garage));
    expect(detail.status).toBe(200);
    expect(detail.body.review).toBeNull();
  });
  it('#20: a blocked business cannot edit its pending quote', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const requestId = await newRequest(customer);
    const q = await quote(garage, requestId);
    expect(q.status).toBe(201);
    await prisma.userBlock.create({ data: { blockerId: customer.userId, blockedId: garage.userId } });

    const edit = await http().patch(`${API}/quotations/${q.body.id}`).set(as(garage)).send({ notes: 'Please call me back' });
    expect(edit.status).toBe(403);
    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: q.body.id } })).notes).toBe('Can start tomorrow');
  });

  it('#21: a message sent while a block is being saved waits for it, then is refused', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const thread = await http().post(`${API}/chat/threads`).set(as(customer)).send({ providerId: garage.profileId });
    expect(thread.status).toBe(201);
    const threadId = thread.body.id as string;

    // A block in flight: it holds the pair's lock (as SafetyService.block does) and commits 400 ms later.
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const blocking = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${blockPairKey(garage.userId, customer.userId)}))`;
      await tx.userBlock.create({ data: { blockerId: customer.userId, blockedId: garage.userId } });
      locked();
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await lockTaken;
    const sent = await http().post(`${API}/chat/threads/${threadId}/messages`).set(as(garage)).send({ content: 'hello?' });
    await blocking;

    expect(sent.status).toBe(403);
    expect(await prisma.message.count({ where: { threadId } })).toBe(0);
  });
  it('#22: one person can have at most 10 reports waiting; a repeat still returns the existing report', async () => {
    const reporter = await register('CUSTOMER');
    const target = await register('PROVIDER');
    const other = await register('PROVIDER');
    // A chat with both, so each is someone the reporter can report.
    for (const p of [target, other]) {
      expect((await http().post(`${API}/chat/threads`).set(as(reporter)).send({ providerId: p.profileId })).status).toBe(201);
    }
    await prisma.contentReport.createMany({
      data: [
        { reporterId: reporter.userId, targetType: 'USER', targetId: target.userId, reason: 'SPAM' },
        ...Array.from({ length: 9 }, (_, i) => ({ reporterId: reporter.userId, targetType: 'MESSAGE', targetId: `gone-${suffix}-${i}`, reason: 'SPAM' })),
      ],
    });

    const repeat = await http().post(`${API}/reports`).set(as(reporter)).send({ targetType: 'USER', targetId: target.userId, reason: 'SPAM' });
    expect(repeat.status).toBe(201);
    const fresh = await http().post(`${API}/reports`).set(as(reporter)).send({ targetType: 'USER', targetId: other.userId, reason: 'SCAM' });
    expect(fresh.status).toBe(429);
    expect(fresh.body.message).toMatch(/many reports waiting/);
    expect(await prisma.contentReport.count({ where: { reporterId: reporter.userId } })).toBe(10);
  });

  it('#22: reports sent all at once cannot get past the cap', async () => {
    const reporter = await register('CUSTOMER');
    const targets = await Promise.all(Array.from({ length: 5 }, () => register('CUSTOMER')));
    await prisma.contentReport.createMany({
      data: Array.from({ length: 9 }, (_, i) => ({ reporterId: reporter.userId, targetType: 'MESSAGE', targetId: `gone2-${suffix}-${i}`, reason: 'SPAM' })),
    });
    const me = { sub: reporter.userId, role: 'CUSTOMER' } as never;
    const results = await Promise.allSettled(
      targets.map((t) => app.get(SafetyService).report(me, { targetType: 'USER', targetId: t.userId, reason: 'SPAM' } as never)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.contentReport.count({ where: { reporterId: reporter.userId, status: 'OPEN' } })).toBe(10);
  });

  it('#22: the admin report list says how many are open in total', async () => {
    const list = await app.get(SafetyService).listOpenReports();
    expect(list.total).toBe(await prisma.contentReport.count({ where: { status: 'OPEN' } }));
    expect(list.items.length).toBe(Math.min(100, list.total));
  });
  it('#29: an admin status decision is logged even when no payment rule is overridden', async () => {
    const customer = await register('CUSTOMER');
    const garage = await register('PROVIDER');
    const { bookingId } = await booking(customer, garage);
    const before = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    const admin = { sub: garage.userId, role: 'ADMIN' } as never; // the acting admin's id; role decides the path

    await app.get(BookingsService).updateStatus(bookingId, admin, 'CANCELLED');

    const rows = await prisma.auditLog.findMany({ where: { entityType: 'Booking', entityId: bookingId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: garage.userId, actorRole: 'ADMIN', action: 'booking.admin_status',
      oldValues: { status: before.status }, newValues: { status: 'CANCELLED' },
    });
  });
  it('outbox: a batch becomes one in-app row per event (id = event id), never twice on retry; closed accounts get none', async () => {
    const a = await register('CUSTOMER');
    const closed = await register('CUSTOMER');
    await prisma.user.update({ where: { id: closed.userId }, data: { isActive: false } });
    const due = new Date(Date.now() - 1000); // due by the DB clock (see e2e-scheduled-jobs)
    const events = await Promise.all(
      [a.userId, a.userId, closed.userId].map((userId, i) =>
        prisma.outboxEvent.create({ data: { type: `test.batche.${suffix}`, payload: { userId, title: `Alert ${i}`, body: 'Open Weyro' }, nextAttemptAt: due } }),
      ),
    );
    const outbox = new OutboxService(prisma, (batch) => app.get(NotificationsService).deliverOutboxBatch(batch));
    await outbox.drain(100, 5_000);
    // A retry of the same events (e.g. the sent mark was lost) adds nothing.
    await prisma.outboxEvent.updateMany({ where: { id: { in: events.map((e) => e.id) } }, data: { sentAt: null, nextAttemptAt: due } });
    await outbox.drain(100, 5_000);

    const rows = await prisma.notification.findMany({ where: { id: { in: events.map((e) => e.id) } }, orderBy: { title: 'asc' } });
    expect(rows.map((r) => [r.id, r.userId, r.title])).toEqual([
      [events[0].id, a.userId, 'Alert 0'],
      [events[1].id, a.userId, 'Alert 1'],
    ]);
    expect(await prisma.outboxEvent.count({ where: { id: { in: events.map((e) => e.id) }, sentAt: null } })).toBe(0);
    await prisma.outboxEvent.deleteMany({ where: { type: `test.batche.${suffix}` } });
  });
});
