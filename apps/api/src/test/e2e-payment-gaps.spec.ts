/**
 * Money that could go missing or be taken twice: buying a part again after its payment failed, a booking
 * paid on a second try whose webhook never arrives, and a dealer who is never told an order was paid.
 * Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { PAYMENT_GATEWAY, PaymentGateway } from '../modules/payments/interfaces/payment-gateway.interface';
import { PaymentReconcileService } from '../modules/tasks/payment-reconcile.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string };
type GatewayPayment = { id: string; order_id: string; amount: number; currency: string; status: string };

describe('Payments that fail first (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  const HOUR = 3_600_000;
  const SHIP = { shippingName: 'Asha Rao', shippingPhone: '+919000000001', shippingAddress: 'Road 3, Jubilee Hills', shippingCity: 'Hyderabad', shippingPincode: '500033' };
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];
  const partIds: string[] = [];
  let customer: Session, garage: Session, dealer: Session;
  /** What Razorpay would answer when the reconcile job asks about an order. */
  const atGateway = new Map<string, GatewayPayment[]>();

  const register = async (providerType?: 'GARAGE' | 'PARTS_DEALER'): Promise<Session> => {
    const phone = `+9176${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-gaps-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone),
      password: 'Gaps12345!', role: providerType ? 'PROVIDER' : 'CUSTOMER', firstName: 'Asha', lastName: 'Rao',
      ...(providerType ? { providerType, businessName: `Gaps ${providerType}`, address: 'Madhapur', latitude: 17.44, longitude: 78.39 } : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (providerType) await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

  const newPart = async (): Promise<string> => {
    const part = await prisma.sparePart.create({
      data: { providerId: dealer.profileId, name: 'Wiper blade', partNumber: `W-${suffix}-${partIds.length}`, condition: 'OEM', price: 300, stockQuantity: 5 },
    });
    partIds.push(part.id);
    return part.id;
  };
  const buy = async (partId: string, extra: object = {}): Promise<{ orderId: string; razorpayOrderId: string; totalAmount: number }> => {
    const res = await http().post(`${API}/spare-parts/${partId}/orders`).set(as(customer)).send({ quantity: 1, ...SHIP, ...extra });
    expect(res.status).toBe(201);
    return res.body;
  };
  const webhook = async (event: 'payment.captured' | 'payment.failed', gatewayOrderId: string, rupees: number) => {
    const res = await http().post(`${API}/payments/webhook`).set('x-razorpay-signature', 'mock_webhook_sig').send({
      id: `evt_gaps_${suffix}_${seq++}`, event,
      payload: { payment: { entity: { id: `pay_gaps_${suffix}_${seq}`, order_id: gatewayOrderId, amount: rupees * 100, currency: 'INR' } } },
    });
    expect(res.status).toBe(201);
  };
  const verify = (order: { orderId: string; razorpayOrderId: string }) =>
    http().post(`${API}/spare-parts/orders/${order.orderId}/verify`).set(as(customer))
      .send({ razorpayOrderId: order.razorpayOrderId, razorpayPaymentId: `pay_app_${suffix}_${seq++}`, razorpaySignature: 'mock_signature' });
  const orderStatus = async (id: string) => (await prisma.sparePartOrder.findUniqueOrThrow({ where: { id } })).status;
  const paidAlerts = async (orderId: string) =>
    (await prisma.outboxEvent.findMany({ where: { type: 'spare-part.paid', payload: { path: ['data', 'orderId'], equals: orderId } } }))
      .map((e) => e.payload as { userId: string; title: string });

  /** An accepted booking whose first payment attempt failed; returns its payment row. */
  const bookingWithFailedPayment = async () => {
    const req = await http().post(`${API}/damage-requests`).set(as(customer)).send({
      category: 'REPAIR', title: 'Gaps job', description: 'Payment gap test', address: 'Road 3, Jubilee Hills',
      latitude: 17.43, longitude: 78.41, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(req.status).toBe(201);
    requestIds.push(req.body.id);
    const quote = await http().post(`${API}/damage-requests/${req.body.id}/quotations`).set(as(garage))
      .send({ partsCost: 0, labourCost: 900, etaDescription: 'Tomorrow, 3 hours' });
    expect(quote.status).toBe(201);
    const booking = await http().post(`${API}/quotations/${quote.body.id}/accept`).set(as(customer)).send({});
    expect(booking.status).toBe(201);
    const started = await http().post(`${API}/payments/create-order`).set(as(customer)).send({ bookingId: booking.body.id });
    expect(started.status).toBe(201);
    await webhook('payment.failed', started.body.orderId, 900);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { gatewayOrderId: started.body.orderId } });
    expect(payment.status).toBe('FAILED');
    return { ...payment, gatewayOrderId: started.body.orderId as string };
  };
  const secondTryAtGateway = (gatewayOrderId: string, rupees: number, status = 'captured') =>
    atGateway.set(gatewayOrderId, [
      { id: `pay_first_${seq}`, order_id: gatewayOrderId, amount: rupees * 100, currency: 'INR', status: 'failed' },
      ...(status ? [{ id: `pay_second_${seq++}`, order_id: gatewayOrderId, amount: rupees * 100, currency: 'INR', status }] : []),
    ]);
  /** Runs the job; the app's own every-minute run may hold the lock at that moment, so try again. */
  const reconcileUntil = async (done: () => Promise<boolean>) => {
    for (let i = 0; i < 10 && !(await done()); i++) {
      await app.get(PaymentReconcileService).reconcile();
      if (!(await done())) await new Promise((r) => setTimeout(r, 300));
    }
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    jest.spyOn(app.get<PaymentGateway>(PAYMENT_GATEWAY) as Required<PaymentGateway>, 'fetchOrderPayments')
      .mockImplementation(async (id: string) => atGateway.get(id) ?? []);
    customer = await register();
    garage = await register('GARAGE');
    dealer = await register('PARTS_DEALER');
  });

  afterAll(async () => {
    await prisma.sparePartOrder.deleteMany({ where: { sparePartId: { in: partIds } } }).catch(() => undefined);
    await prisma.sparePart.deleteMany({ where: { id: { in: partIds } } }).catch(() => undefined);
    await prisma.booking.deleteMany({ where: { requestId: { in: requestIds } } }).catch(() => undefined);
    await prisma.serviceRequest.deleteMany({ where: { id: { in: requestIds } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app?.close();
  });

  describe('buying a part again after its payment failed', () => {
    // One customer may place 10 orders a minute.
    beforeEach(async () => { customer = await register(); });

    it('goes on with the same order, so it can only be paid once', async () => {
      const part = await newPart();
      const first = await buy(part);
      await webhook('payment.failed', first.razorpayOrderId, 300);
      expect(await orderStatus(first.orderId)).toBe('FAILED');

      const again = await buy(part);
      expect(again).toMatchObject({ orderId: first.orderId, razorpayOrderId: first.razorpayOrderId });
      expect(await prisma.sparePartOrder.count({ where: { sparePartId: part } })).toBe(1);
      expect((await verify(again)).status).toBe(201);
      expect(await orderStatus(first.orderId)).toBe('PAID');
    });

    it('with another quantity cancels the failed order; if that one is paid late, the money goes back', async () => {
      const part = await newPart();
      const first = await buy(part);
      await webhook('payment.failed', first.razorpayOrderId, 300);
      const second = await buy(part, { quantity: 2 });
      expect(second).toMatchObject({ totalAmount: 600 });
      expect(second.orderId).not.toBe(first.orderId);
      expect(await orderStatus(first.orderId)).toBe('CANCELLED');

      await webhook('payment.captured', first.razorpayOrderId, 300);
      expect(await orderStatus(first.orderId)).toBe('REFUNDED');
    });

    it.each(['PENDING', 'FAILED'] as const)('a %s order at an old price is not reused: the customer pays the price on screen', async (status) => {
      const part = await newPart();
      const first = await buy(part);
      await prisma.sparePartOrder.update({ where: { id: first.orderId }, data: { status } });
      await prisma.sparePart.update({ where: { id: part }, data: { price: 250 } });
      expect(await buy(part)).toMatchObject({ totalAmount: 250 });
      expect(await orderStatus(first.orderId)).toBe('CANCELLED');
    });

    it('goes on with the same order for a price that is not whole rupees', async () => {
      const part = await newPart();
      await prisma.sparePart.update({ where: { id: part }, data: { price: 10.03 } });
      const first = await buy(part, { quantity: 3 });
      expect(await buy(part, { quantity: 3 })).toMatchObject({ orderId: first.orderId, totalAmount: 30.09 });
    });

    it('leaves no other payable order behind when it goes on with one', async () => {
      const part = await newPart();
      const kept = await buy(part);
      const row = await prisma.sparePartOrder.findUniqueOrThrow({ where: { id: kept.orderId } });
      const { id: _id, ref: _ref, ...copy } = row;
      const older = await prisma.sparePartOrder.create({
        data: { ...copy, status: 'FAILED', gatewayOrderId: `order_old_${suffix}`, createdAt: new Date(row.createdAt.getTime() - HOUR) },
      });
      expect((await buy(part)).orderId).toBe(kept.orderId);
      expect(await orderStatus(older.id)).toBe('CANCELLED');
    });

    it('an order older than a day is replaced, because the check for lost payments only looks back a week', async () => {
      const part = await newPart();
      const first = await buy(part);
      await prisma.sparePartOrder.update({ where: { id: first.orderId }, data: { status: 'FAILED', createdAt: new Date(Date.now() - 25 * HOUR) } });
      expect((await buy(part)).orderId).not.toBe(first.orderId);
      expect(await orderStatus(first.orderId)).toBe('CANCELLED');
    });
  });

  /** Runs `during` inside each Razorpay "create order" call that `action` causes. */
  const whileRazorpayAnswers = async <T>(during: () => Promise<unknown>, action: () => Promise<T>): Promise<T> => {
    const gateway = app.get<PaymentGateway>(PAYMENT_GATEWAY);
    const answer = gateway.createOrder.bind(gateway);
    const spy = jest.spyOn(gateway, 'createOrder').mockImplementation(async (params) => {
      await during();
      return answer(params);
    });
    try {
      return await action();
    } finally {
      spy.mockRestore();
    }
  };

  it('sells nothing more when the earlier order is paid while the new one is being made', async () => {
    const part = await newPart();
    const first = await buy(part);
    const res = await whileRazorpayAnswers(
      () => webhook('payment.captured', first.razorpayOrderId, 300),
      async () => http().post(`${API}/spare-parts/${part}/orders`).set(as(customer)).send({ quantity: 2, ...SHIP }),
    );
    expect(res.status).toBe(409);
    expect(await orderStatus(first.orderId)).toBe('PAID');
    expect(await prisma.sparePartOrder.count({ where: { sparePartId: part } })).toBe(1);
  });

  it('makes no order for an account deleted while the order is being made', async () => {
    const [part, leaver] = [await newPart(), await register()];
    const res = await whileRazorpayAnswers(
      () => prisma.customerProfile.update({ where: { id: leaver.profileId }, data: { deletedAt: new Date() } }),
      async () => http().post(`${API}/spare-parts/${part}/orders`).set(as(leaver)).send({ quantity: 1, ...SHIP }),
    );
    expect(res.status).toBe(409);
    expect(await prisma.sparePartOrder.count({ where: { sparePartId: part } })).toBe(0);
  });

  it('buying the same part from two phones at once makes one order', async () => {
    const part = await newPart();
    // Razorpay takes a moment to answer, so all three have looked for an earlier order before any is saved.
    const orders = await whileRazorpayAnswers(
      () => new Promise((r) => setTimeout(r, 400)),
      () => Promise.all([buy(part), buy(part), buy(part)]),
    );
    expect(new Set(orders.map((o) => o.orderId)).size).toBe(1);
    expect(await prisma.sparePartOrder.count({ where: { sparePartId: part } })).toBe(1);
  });

  describe('a booking paid on the second try, webhook lost', () => {
    const statusOf = async (id: string) => (await prisma.payment.findUniqueOrThrow({ where: { id } })).status;
    const age = (id: string, hours = 1) => prisma.payment.update({ where: { id }, data: { updatedAt: new Date(Date.now() - hours * HOUR) } });

    it('is found by the every-minute check and counts as paid', async () => {
      const payment = await bookingWithFailedPayment();
      secondTryAtGateway(payment.gatewayOrderId, 900);
      await age(payment.id);
      await reconcileUntil(async () => (await statusOf(payment.id)) === 'CAPTURED');
      expect(await statusOf(payment.id)).toBe('CAPTURED');
    });

    // Raw SQL: Prisma would set updatedAt to now.
    const lastTouchedDaysAgo = (bookingId: string, days: number) =>
      prisma.$executeRaw`UPDATE "bookings" SET "updatedAt" = now() - make_interval(days => ${days}::int) WHERE "id" = ${bookingId}`;

    it('is found however old the booking is, while it can still be paid', async () => {
      const payment = await bookingWithFailedPayment();
      secondTryAtGateway(payment.gatewayOrderId, 900);
      await lastTouchedDaysAgo(payment.bookingId, 8);
      await age(payment.id);
      await reconcileUntil(async () => (await statusOf(payment.id)) === 'CAPTURED');
      expect(await statusOf(payment.id)).toBe('CAPTURED');
    });

    it('a booking cancelled over a week ago is no longer asked about', async () => {
      const [old, recent] = [await bookingWithFailedPayment(), await bookingWithFailedPayment()];
      await prisma.booking.update({ where: { id: old.bookingId }, data: { status: 'CANCELLED' } });
      await lastTouchedDaysAgo(old.bookingId, 8);
      const asked = jest.mocked((app.get(PAYMENT_GATEWAY) as Required<PaymentGateway>).fetchOrderPayments);
      asked.mockClear();
      await age(old.id, 2);
      await age(recent.id);
      // The other one was looked at, so the job really ran.
      await reconcileUntil(async () => asked.mock.calls.some(([id]) => id === recent.gatewayOrderId));
      const ids = asked.mock.calls.map(([id]) => id);
      expect(ids).toContain(recent.gatewayOrderId);
      expect(ids).not.toContain(old.gatewayOrderId);
    });

    it('is refunded when the booking was cancelled meanwhile', async () => {
      const payment = await bookingWithFailedPayment();
      secondTryAtGateway(payment.gatewayOrderId, 900);
      await prisma.booking.update({ where: { id: payment.bookingId }, data: { status: 'CANCELLED' } });
      await age(payment.id);
      await reconcileUntil(async () => ['REFUND_PENDING', 'REFUNDED'].includes(await statusOf(payment.id)));
      expect(['REFUND_PENDING', 'REFUNDED']).toContain(await statusOf(payment.id));
    });

    it('stays failed when no try succeeded, moves to the back of the queue, and writes no audit row', async () => {
      const payment = await bookingWithFailedPayment();
      secondTryAtGateway(payment.gatewayOrderId, 900, '');
      const old = (await age(payment.id)).updatedAt.getTime();
      await reconcileUntil(async () => (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).updatedAt.getTime() > old);
      const after = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(after.status).toBe('FAILED');
      expect(after.updatedAt.getTime()).toBeGreaterThan(old);
      expect(await prisma.auditLog.count({ where: { entityId: payment.id } })).toBe(0);
    });
  });

  describe('the dealer is told that an order was paid', () => {
    // Another customer: one may place 10 orders a minute.
    beforeAll(async () => { customer = await register(); });

    const expectBothToldOnce = async (orderId: string) => {
      const alerts = await paidAlerts(orderId);
      expect(alerts.map((a) => a.userId).sort()).toEqual([customer.userId, dealer.userId].sort());
      expect(alerts.find((a) => a.userId === dealer.userId)?.title).toBe('New paid order');
    };

    it('when the app confirms first and the webhook comes later: once each', async () => {
      const order = await buy(await newPart());
      expect((await verify(order)).status).toBe(201);
      await webhook('payment.captured', order.razorpayOrderId, 300);
      await expectBothToldOnce(order.orderId);
    });

    it('when the webhook comes first', async () => {
      const order = await buy(await newPart());
      await webhook('payment.captured', order.razorpayOrderId, 300);
      expect((await verify(order)).body.status).toBe('ALREADY_PAID');
      await expectBothToldOnce(order.orderId);
    });

    it('when only the every-minute check finds the payment', async () => {
      const order = await buy(await newPart());
      secondTryAtGateway(order.razorpayOrderId, 300);
      await prisma.sparePartOrder.update({ where: { id: order.orderId }, data: { updatedAt: new Date(Date.now() - HOUR) } });
      await reconcileUntil(async () => (await orderStatus(order.orderId)) === 'PAID');
      await expectBothToldOnce(order.orderId);
    });

    it('nobody is told "paid" when the part sold out and the money goes back', async () => {
      const part = await newPart();
      const order = await buy(part);
      await prisma.sparePart.update({ where: { id: part }, data: { stockQuantity: 0 } });
      await webhook('payment.captured', order.razorpayOrderId, 300);
      expect(await orderStatus(order.orderId)).toBe('REFUNDED');
      expect(await paidAlerts(order.orderId)).toEqual([]);
    });
  });
});
