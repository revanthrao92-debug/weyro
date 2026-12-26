/**
 * Manual refunds (owner's choice, 26 Dec 2026): no refund leaves until an admin presses Refund.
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
import { AccountDeletionService } from '../modules/auth/account-deletion.service';
import { CheckoutService } from '../modules/checkout/checkout.service';
import { signCheckout } from '../modules/checkout/checkout-token';
import { PaymentsService } from '../modules/payments/payments.service';
import { PAYMENT_GATEWAY, PaymentGateway } from '../modules/payments/interfaces/payment-gateway.interface';
import { SparePartsService } from '../modules/spare-parts/spare-parts.service';
import { NotificationsService } from '../modules/notifications/notifications.service';
import { PaymentReconcileService } from '../modules/tasks/payment-reconcile.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string };
type Waiting = { kind: string; id: string; targetId: string; ref: string; amount: number; overdue: boolean; lastTryFailed: boolean };

describe('Manual refunds (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  const SHIP = { shippingName: 'Asha Rao', shippingPhone: '+919000000001', shippingAddress: 'Road 3, Jubilee Hills', shippingCity: 'Hyderabad', shippingPincode: '500033' };
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  let payments: PaymentsService;
  let refundCall: jest.SpyInstance;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];
  const partIds: string[] = [];
  let customer: Session, garage: Session, dealer: Session, admin: Session;
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

  const register = async (providerType?: 'GARAGE' | 'PARTS_DEALER'): Promise<Session> => {
    const phone = `+9175${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-manual-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone),
      password: 'Manual12345!', role: providerType ? 'PROVIDER' : 'CUSTOMER', firstName: 'Asha', lastName: 'Rao',
      ...(providerType ? { providerType, businessName: `Manual ${providerType}`, address: 'Madhapur', latitude: 17.44, longitude: 78.39 } : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (providerType) await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id };
  };

  /** An accepted job with a payment started; `pay` says whether the customer finished paying. */
  const newBooking = async (pay = true) => {
    const req = await http().post(`${API}/damage-requests`).set(as(customer)).send({
      category: 'REPAIR', title: 'Manual refund job', description: 'Refund test', address: 'Road 3, Jubilee Hills',
      latitude: 17.43, longitude: 78.41, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(req.status).toBe(201);
    requestIds.push(req.body.id);
    const quote = await http().post(`${API}/damage-requests/${req.body.id}/quotations`).set(as(garage))
      .send({ partsCost: 0, labourCost: 900, etaDescription: 'Tomorrow, 3 hours' });
    expect(quote.status).toBe(201);
    const booking = await http().post(`${API}/quotations/${quote.body.id}/accept`).set(as(customer)).send({});
    expect(booking.status).toBe(201);
    const order = await http().post(`${API}/payments/create-order`).set(as(customer)).send({ bookingId: booking.body.id });
    expect(order.status).toBe(201);
    const bookingId = booking.body.id as string;
    if (pay) expect((await verify(bookingId, order.body.orderId)).status).toBe(201);
    return { bookingId, orderId: order.body.orderId as string };
  };
  const verify = (bookingId: string, orderId: string) =>
    http().post(`${API}/payments/verify`).set(as(customer))
      .send({ bookingId, orderId, paymentId: `pay_manual_${suffix}_${seq++}`, signature: 'mock_signature' });
  const cancel = async (bookingId: string) => {
    const res = await http().patch(`${API}/bookings/${bookingId}/status`).set(as(customer)).send({ status: 'CANCELLED' });
    expect(res.status).toBe(200);
  };
  const paymentOf = (bookingId: string) => prisma.payment.findFirstOrThrow({ where: { bookingId } });
  const buy = async (stock = 5) => {
    const part = await prisma.sparePart.create({
      data: { providerId: dealer.profileId, name: 'Wiper blade', partNumber: `M-${suffix}-${partIds.length}`, condition: 'OEM', price: 300, stockQuantity: stock },
    });
    partIds.push(part.id);
    const res = await http().post(`${API}/spare-parts/${part.id}/orders`).set(as(customer)).send({ quantity: 1, ...SHIP });
    expect(res.status).toBe(201);
    return { partId: part.id, orderId: res.body.orderId as string, gatewayOrderId: res.body.razorpayOrderId as string };
  };
  const captured = async (gatewayOrderId: string, rupees: number) => {
    const res = await http().post(`${API}/payments/webhook`).set('x-razorpay-signature', 'mock_webhook_sig').send({
      id: `evt_manual_${suffix}_${seq++}`, event: 'payment.captured',
      payload: { payment: { entity: { id: `pay_manual_${suffix}_${seq}`, order_id: gatewayOrderId, amount: rupees * 100, currency: 'INR' } } },
    });
    expect(res.status).toBe(201);
  };
  const waiting = async (id: string): Promise<Waiting | undefined> => {
    const res = await http().get(`${API}/admin/refunds-waiting`).set(as(admin));
    expect(res.status).toBe(200);
    return res.body.items.find((row: Waiting) => row.id === id);
  };
  const alertsFor = async (ref: string) =>
    (await prisma.outboxEvent.findMany({ where: { type: 'payment.refund_waiting', payload: { path: ['userId'], equals: admin.userId } } }))
      .map((e) => e.payload as { title: string; body: string }).filter((p) => p.body.startsWith(ref));

  beforeAll(async () => {
    env.REFUNDS_AUTOMATIC = false;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    payments = app.get(PaymentsService);
    refundCall = jest.spyOn(app.get<PaymentGateway>(PAYMENT_GATEWAY), 'refundPayment');
    garage = await register('GARAGE');
    dealer = await register('PARTS_DEALER');
    const adminUser = await prisma.user.create({
      data: {
        email: `e2e-manual-admin-${suffix}@example.com`, phone: `+9175${suffix}${seq++}`, passwordHash: '',
        role: 'ADMIN', phoneVerified: true, totpEnabledAt: new Date(),
      },
    });
    users.push(adminUser.id);
    const token = await app.get(JwtService).signAsync(
      { sub: adminUser.id, email: adminUser.email, phone: adminUser.phone, role: 'ADMIN' },
      { secret: env.JWT_ACCESS_SECRET, expiresIn: '15m' },
    );
    admin = { token, userId: adminUser.id, profileId: '' };
  });
  beforeEach(async () => {
    refundCall.mockClear();
    customer = await register(); // one customer can only buy so much a minute
  });
  afterEach(() => { env.REFUNDS_AUTOMATIC = false; });

  afterAll(async () => {
    env.REFUNDS_AUTOMATIC = true;
    await prisma.sparePartOrder.deleteMany({ where: { sparePartId: { in: partIds } } }).catch(() => undefined);
    await prisma.sparePart.deleteMany({ where: { id: { in: partIds } } }).catch(() => undefined);
    await prisma.booking.deleteMany({ where: { requestId: { in: requestIds } } }).catch(() => undefined);
    await prisma.serviceRequest.deleteMany({ where: { id: { in: requestIds } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app?.close();
  });

  it('a cancelled paid job waits: nothing is sent until the admin presses Refund, and then once', async () => {
    const { bookingId } = await newBooking();
    await cancel(bookingId);
    await payments.refundIfBookingCancelled(); // the every-minute sweep
    expect(refundCall).not.toHaveBeenCalled();
    const payment = await paymentOf(bookingId);
    expect(payment.status).toBe('CAPTURED');
    const { ref } = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(await waiting(payment.id)).toMatchObject({ kind: 'booking', targetId: bookingId, ref, amount: 900, overdue: false, lastTryFailed: false });

    // The admin is told once, however often the job runs.
    await payments.alertWaitingRefunds();
    await payments.alertWaitingRefunds();
    expect(await alertsFor(ref)).toEqual([expect.objectContaining({ title: 'Refund to approve: ₹900' })]);

    const ledger = await http().get(`${API}/admin/escrow-ledger`).set(as(admin));
    expect(ledger.status).toBe(200);
    expect(ledger.body.find((row: any) => row.paymentId === payment.id).status).toBe('REFUND_WAITING');

    const press = () => http().post(`${API}/admin/bookings/${bookingId}/refund`).set(as(admin));
    expect((await press()).status).toBe(201);
    expect((await press()).status).toBe(201);
    expect(refundCall).toHaveBeenCalledTimes(1);
    expect((await paymentOf(bookingId)).status).toBe('REFUNDED');
    expect(await waiting(payment.id)).toBeUndefined();
    const told = await prisma.outboxEvent.findMany({ where: { type: 'payment.refund_sent', payload: { path: ['data', 'bookingId'], equals: bookingId } } });
    expect(told.map((e) => (e.payload as { userId: string }).userId)).toEqual([customer.userId]);
  });

  it('paid after the job was cancelled: never "paid", and the 24-hour promise instead', async () => {
    const { bookingId, orderId } = await newBooking(false);
    await cancel(bookingId);
    const first = await verify(bookingId, orderId);
    expect(first.status).toBe(409);
    expect(first.body.message).toContain('Weyro will refund you within 24 hours');
    expect((await verify(bookingId, orderId)).status).toBe(409); // now stored as CAPTURED
    const token = signCheckout({
      kind: 'booking', id: bookingId, orderId, amountInPaise: 90000, currency: 'INR',
      customerProfileId: customer.profileId, userId: customer.userId, returnUrl: 'weyro://payment-result',
    });
    expect(
      await app.get(CheckoutService).complete(token, { razorpay_order_id: orderId, razorpay_payment_id: 'pay_x', razorpay_signature: 'mock_signature' }),
    ).toContain('status=failed');
    expect(refundCall).not.toHaveBeenCalled();
    expect(await waiting((await paymentOf(bookingId)).id)).toMatchObject({ amount: 900 });
  });

  it('a parts order cancelled while paying waits too; refunding it adds no stock', async () => {
    const { partId, orderId, gatewayOrderId } = await buy();
    expect((await http().post(`${API}/spare-parts/orders/${orderId}/cancel`).set(as(customer))).status).toBeLessThan(300);
    await captured(gatewayOrderId, 300);
    expect(refundCall).not.toHaveBeenCalled();
    const { ref, status } = await prisma.sparePartOrder.findUniqueOrThrow({ where: { id: orderId } });
    expect(status).toBe('CANCELLED');
    expect(await waiting(orderId)).toMatchObject({ kind: 'order', targetId: orderId, ref, amount: 300 });

    // The buyer sees that it is coming, never the gateway's own number.
    const seen = await http().get(`${API}/spare-parts/orders/${orderId}`).set(as(customer));
    expect(seen.body.refundWaiting).toBe(true);
    expect(seen.body).not.toHaveProperty('gatewayPaymentId');
    // An account that is owed money can't be deleted.
    await expect((app.get(AccountDeletionService) as any).findOpenWork(customer.profileId, undefined, [{ customerId: customer.profileId }])).resolves.toBeTruthy();

    const record = await http().get(`${API}/admin/records/${ref}`).set(as(admin));
    expect(record.body.actions.refund).toEqual({ kind: 'order', id: orderId, amount: 300 });
    const press = () => http().post(`${API}/spare-parts/orders/${orderId}/refund`).set(as(admin));
    expect((await press()).body).toMatchObject({ status: 'REFUNDED' });
    expect((await press()).body).toMatchObject({ status: 'REFUNDED' });
    expect(refundCall).toHaveBeenCalledTimes(1);
    expect((await prisma.sparePart.findUniqueOrThrow({ where: { id: partId } })).stockQuantity).toBe(5);
    expect(await waiting(orderId)).toBeUndefined();
  });

  it('a part that sold out while paying waits; a refused refund stays on the list', async () => {
    const { partId, orderId, gatewayOrderId } = await buy();
    await prisma.sparePart.update({ where: { id: partId }, data: { stockQuantity: 0 } });
    const res = await http().post(`${API}/spare-parts/orders/${orderId}/verify`).set(as(customer))
      .send({ razorpayOrderId: gatewayOrderId, razorpayPaymentId: `pay_sold_${suffix}`, razorpaySignature: 'mock_signature' });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('Weyro will refund you within 24 hours');
    refundCall.mockRejectedValueOnce(new Error('Razorpay said no'));
    expect((await http().post(`${API}/spare-parts/orders/${orderId}/refund`).set(as(admin))).status).toBeGreaterThanOrEqual(400);
    expect(await waiting(orderId)).toBeDefined();
    expect((await http().post(`${API}/spare-parts/orders/${orderId}/refund`).set(as(admin))).body.status).toBe('REFUNDED');
    expect((await prisma.sparePart.findUniqueOrThrow({ where: { id: partId } })).stockQuantity).toBe(0);
  });

  it('an order cancelled before anyone paid is not a refund', async () => {
    const { orderId } = await buy();
    await http().post(`${API}/spare-parts/orders/${orderId}/cancel`).set(as(customer));
    expect(await waiting(orderId)).toBeUndefined();
    expect((await http().post(`${API}/spare-parts/orders/${orderId}/refund`).set(as(admin))).status).toBe(409);
  });

  it('marks a refund that has waited over 24 hours', async () => {
    const { bookingId } = await newBooking();
    await cancel(bookingId);
    const { id } = await paymentOf(bookingId);
    await prisma.auditLog.create({
      data: { action: 'payment.refund_waiting', entityType: 'Payment', entityId: id, createdAt: new Date(Date.now() - 25 * 3_600_000) },
    });
    expect(await waiting(id)).toMatchObject({ overdue: true });
  });

  it('only an admin can see the list', async () => {
    for (const who of [customer, garage]) {
      expect((await http().get(`${API}/admin/refunds-waiting`).set(as(who))).status).toBe(403);
    }
  });

  it('switched back to automatic, the waiting ones are sent by the every-minute job', async () => {
    const { bookingId } = await newBooking();
    await cancel(bookingId);
    env.REFUNDS_AUTOMATIC = true;
    try {
      await payments.refundIfBookingCancelled((await paymentOf(bookingId)).id);
    } finally {
      env.REFUNDS_AUTOMATIC = false;
    }
    expect((await paymentOf(bookingId)).status).toBe('REFUNDED');
  });

  describe('when Razorpay does not finish a refund', () => {
    const HOUR = 3_600_000;
    let gateway: Required<PaymentGateway>;
    beforeAll(() => { gateway = app.get(PAYMENT_GATEWAY); });

    const refundFailed = async (gatewayPaymentId: string, refundId: string, rupees: number) => {
      const res = await http().post(`${API}/payments/webhook`).set('x-razorpay-signature', 'mock_webhook_sig').send({
        id: `evt_failed_${suffix}_${seq++}`, event: 'refund.failed',
        payload: { refund: { entity: { id: refundId, payment_id: gatewayPaymentId, amount: rupees * 100, currency: 'INR' } } },
      });
      expect(res.status).toBe(201);
    };
    /** Presses Refund as with the real Razorpay, which confirms later by webhook. */
    const pressBooking = async (bookingId: string) => {
      const real = jest.spyOn(gateway, 'supportsServerBinding').mockReturnValue(true);
      try {
        const res = await http().post(`${API}/admin/bookings/${bookingId}/refund`).set(as(admin));
        expect(res.body).toMatchObject({ status: 'REFUND_PENDING' });
      } finally {
        real.mockRestore();
      }
    };
    const cancelledPaidJob = async () => {
      const { bookingId } = await newBooking();
      await cancel(bookingId);
      const { ref } = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
      await payments.alertWaitingRefunds();
      return { bookingId, ref, payment: await paymentOf(bookingId) };
    };

    it('a job refund that fails later comes back, alerts again, and can be sent again', async () => {
      const { bookingId, ref, payment } = await cancelledPaidJob();
      await pressBooking(bookingId);
      const first = await prisma.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
      await refundFailed(payment.gatewayPaymentId!, first.gatewayRefundId!, 900);
      expect(await waiting(payment.id)).toMatchObject({ lastTryFailed: true });
      await payments.alertWaitingRefunds();
      await payments.alertWaitingRefunds();
      expect((await alertsFor(ref)).map((a) => a.title).sort()).toEqual(['Refund failed: ₹900', 'Refund to approve: ₹900']);
      await http().post(`${API}/admin/bookings/${bookingId}/refund`).set(as(admin));
      expect(refundCall).toHaveBeenCalledTimes(2);
      expect((await paymentOf(bookingId)).status).toBe('REFUNDED');
    });

    it('a parts refund that fails later comes back too, without a second restock', async () => {
      const { partId, orderId, gatewayOrderId } = await buy();
      await captured(gatewayOrderId, 300); // paid: 4 left
      const press = () => http().post(`${API}/spare-parts/orders/${orderId}/refund`).set(as(admin));
      expect((await press()).body).toMatchObject({ status: 'REFUNDED' }); // back to 5
      const { gatewayPaymentId, ref } = await prisma.sparePartOrder.findUniqueOrThrow({ where: { id: orderId } });
      await refundFailed(gatewayPaymentId!, 'rfnd_gone', 300);
      expect(await prisma.sparePartOrder.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: 'CANCELLED', refundedAt: null, paidAt: null });
      expect(await waiting(orderId)).toMatchObject({ lastTryFailed: true, amount: 300 });
      await payments.alertWaitingRefunds();
      expect((await alertsFor(ref)).map((a) => a.title)).toEqual(['Refund failed: ₹300']);
      expect((await press()).body).toMatchObject({ status: 'REFUNDED' });
      expect((await prisma.sparePart.findUniqueOrThrow({ where: { id: partId } })).stockQuantity).toBe(5);
    });

    it('a refund nobody confirmed is checked with Razorpay: finished, still on its way, or back on the list', async () => {
      const answer = jest.spyOn(gateway, 'findRefund');
      const real = jest.spyOn(gateway, 'supportsServerBinding');
      try {
        const stuck = async (found: { refundId: string; status: string } | null) => {
          const { bookingId, payment } = await cancelledPaidJob();
          answer.mockResolvedValue(null); // nothing at Razorpay before the first press
          await pressBooking(bookingId);
          await prisma.refund.updateMany({ where: { paymentId: payment.id }, data: { updatedAt: new Date(Date.now() - HOUR) } });
          answer.mockImplementation(async (id: string) => (id === payment.gatewayPaymentId ? found : { refundId: 'other', status: 'pending' }));
          jest.spyOn(gateway, 'supportsServerBinding').mockReturnValue(true);
          await payments.checkUnconfirmedRefunds();
          jest.spyOn(gateway, 'supportsServerBinding').mockReturnValue(false);
          return { status: (await paymentOf(bookingId)).status, listed: !!(await waiting(payment.id)) };
        };
        expect(await stuck({ refundId: 'rfnd_ok', status: 'processed' })).toEqual({ status: 'REFUNDED', listed: false });
        expect(await stuck({ refundId: 'rfnd_wait', status: 'pending' })).toEqual({ status: 'REFUND_PENDING', listed: false });
        expect(await stuck(null)).toEqual({ status: 'CAPTURED', listed: true });
      } finally {
        answer.mockRestore();
        real.mockRestore();
      }
    });

    /** What Razorpay answers when asked for a refund of this payment; every other payment: still on its way. */
    const razorpaySays = (gatewayPaymentId: string, refunds: { refundId: string; status: string }[]) =>
      jest.spyOn(gateway, 'findRefund').mockImplementation(async (id: string, _amount?: number, skip: string[] = []) =>
        id === gatewayPaymentId ? (refunds.find((r) => !skip.includes(r.refundId)) ?? null) : { refundId: 'other', status: 'pending' });
    const paidOrder = async () => {
      const bought = await buy();
      await captured(bought.gatewayOrderId, 300);
      const order = await prisma.sparePartOrder.findUniqueOrThrow({ where: { id: bought.orderId } });
      return { ...bought, gatewayPaymentId: order.gatewayPaymentId! };
    };
    const orderNow = (id: string) => prisma.sparePartOrder.findUniqueOrThrow({ where: { id } });
    const stockOf = async (id: string) => (await prisma.sparePart.findUniqueOrThrow({ where: { id } })).stockQuantity;
    // Through the service: the button allows 30 presses a minute, shared by every test here.
    const pressOrder = (id: string) => app.get(SparePartsService).refundOrder(id, admin.userId);
    /** As Razorpay really sends it: the event's number is only in a header, not in the message. */
    const razorpaySends = (eventId: string, event: string, entity: object) =>
      http().post(`${API}/payments/webhook`).set('x-razorpay-signature', 'mock_webhook_sig').set('x-razorpay-event-id', eventId)
        .send({ entity: 'event', event, contains: ['refund'], payload: { refund: { entity } }, created_at: 1 });
    const refundMessage = (event: string, payment_id: string, id: string, rupees: number) =>
      razorpaySends(`evt_real_${suffix}_${seq++}`, event, { id, payment_id, amount: rupees * 100, currency: 'INR' });

    it("reads Razorpay's real messages, whose number is only in the header", async () => {
      const { orderId, gatewayPaymentId } = await paidOrder();
      await pressOrder(orderId);
      const entity = { id: 'rfnd_real', payment_id: gatewayPaymentId, amount: 30000, currency: 'INR' };
      const eventId = `evt_header_${suffix}`;
      expect((await razorpaySends(eventId, 'refund.failed', entity)).body).toMatchObject({ status: 'processed' });
      expect((await orderNow(orderId)).status).toBe('CANCELLED');
      expect((await razorpaySends(eventId, 'refund.failed', entity)).body).toMatchObject({ status: 'ignored' });
    });

    it('a parts refund nobody confirmed is checked too, and comes back when Razorpay has none', async () => {
      const real = jest.spyOn(gateway, 'supportsServerBinding');
      const checked = async (refunds: { refundId: string; status: string }[]) => {
        const { orderId, gatewayPaymentId } = await paidOrder();
        await pressOrder(orderId);
        const answer = razorpaySays(gatewayPaymentId, refunds);
        real.mockReturnValue(true);
        const run = async () => {
          await prisma.$executeRaw`UPDATE spare_part_orders SET "updatedAt" = '2001-01-01' WHERE id = ${orderId}`;
          answer.mockClear();
          await payments.checkUnconfirmedRefunds();
          return answer.mock.calls.filter(([id]) => id === gatewayPaymentId).length;
        };
        try {
          const asked = [await run(), await run()];
          return { asked, status: (await orderNow(orderId)).status, listed: !!(await waiting(orderId)) };
        } finally {
          real.mockReturnValue(false);
          answer.mockRestore();
        }
      };
      try {
        expect(await checked([{ refundId: 'r1', status: 'processed' }])).toEqual({ asked: [1, 0], status: 'REFUNDED', listed: false });
        expect(await checked([{ refundId: 'r2', status: 'pending' }])).toEqual({ asked: [1, 1], status: 'REFUNDED', listed: false });
        expect(await checked([])).toEqual({ asked: [1, 0], status: 'CANCELLED', listed: true });
      } finally {
        real.mockRestore();
      }
    });

    it('leaves a parts refund alone for the first 15 minutes', async () => {
      const { orderId, gatewayPaymentId } = await paidOrder();
      await pressOrder(orderId);
      const real = jest.spyOn(gateway, 'supportsServerBinding').mockReturnValue(true);
      const answer = razorpaySays(gatewayPaymentId, []);
      try {
        await payments.checkUnconfirmedRefunds();
        expect((await orderNow(orderId)).status).toBe('REFUNDED');
      } finally {
        real.mockRestore();
        answer.mockRestore();
      }
    });

    it('half refunded in the Razorpay dashboard: pressing Refund sends the other half', async () => {
      const { bookingId } = await newBooking();
      const payment = await paymentOf(bookingId);
      const half = `rfnd_half_${suffix}`;
      expect((await refundMessage('refund.processed', payment.gatewayPaymentId!, half, 450)).status).toBe(201);
      await cancel(bookingId);
      const answer = razorpaySays(payment.gatewayPaymentId!, [{ refundId: half, status: 'processed' }]);
      try {
        expect((await http().post(`${API}/admin/bookings/${bookingId}/refund`).set(as(admin))).status).toBe(201);
      } finally {
        answer.mockRestore();
      }
      expect(refundCall).toHaveBeenCalledWith(expect.objectContaining({ amountInPaise: 45000 }));
      expect((await paymentOf(bookingId)).status).toBe('REFUNDED');
    });

    it('half refunded in the dashboard: the every-minute check does not take that half for ours', async () => {
      const { bookingId } = await newBooking();
      const payment = await paymentOf(bookingId);
      const half = `rfnd_half2_${suffix}`;
      await refundMessage('refund.processed', payment.gatewayPaymentId!, half, 450);
      await cancel(bookingId);
      await pressBooking(bookingId);
      await prisma.refund.updateMany({ where: { paymentId: payment.id, status: 'PENDING' }, data: { updatedAt: new Date('2001-01-01') } });
      const real = jest.spyOn(gateway, 'supportsServerBinding').mockReturnValue(true);
      const answer = razorpaySays(payment.gatewayPaymentId!, [{ refundId: half, status: 'processed' }]);
      try {
        await payments.checkUnconfirmedRefunds();
      } finally {
        real.mockRestore();
        answer.mockRestore();
      }
      expect(await waiting(payment.id)).toMatchObject({ amount: 450, lastTryFailed: true });
    });

    it('a failed refund on a job that was not cancelled reaches the admin too', async () => {
      const { bookingId } = await newBooking();
      const payment = await paymentOf(bookingId);
      await pressBooking(bookingId);
      const first = await prisma.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
      // Whatever the job's status is by then, the money is still owed.
      await prisma.booking.update({ where: { id: bookingId }, data: { status: 'COMPLETED' } });
      await refundFailed(payment.gatewayPaymentId!, first.gatewayRefundId!, 900);
      expect(await waiting(payment.id)).toMatchObject({ lastTryFailed: true, amount: 900 });
    });

    it('a late "failed" message about an old try leaves the newer refund alone', async () => {
      const { orderId, gatewayPaymentId } = await paidOrder();
      await pressOrder(orderId);
      await refundMessage('refund.failed', gatewayPaymentId, 'rfnd_old', 300);
      await pressOrder(orderId);
      const answer = razorpaySays(gatewayPaymentId, [{ refundId: 'rfnd_new', status: 'processed' }]);
      try {
        expect((await refundMessage('refund.failed', gatewayPaymentId, 'rfnd_old', 300)).status).toBe(201);
      } finally {
        answer.mockRestore();
      }
      expect((await orderNow(orderId)).status).toBe('REFUNDED');

      const job = await cancelledPaidJob();
      const send = (refundId: string) => {
        refundCall.mockResolvedValueOnce({ refundId, status: 'pending' });
        return pressBooking(job.bookingId);
      };
      await send(`rfnd_try1_${suffix}`);
      await refundFailed(job.payment.gatewayPaymentId!, `rfnd_try1_${suffix}`, 900);
      await send(`rfnd_try2_${suffix}`);
      await refundFailed(job.payment.gatewayPaymentId!, `rfnd_try1_${suffix}`, 900); // known, old
      await refundFailed(job.payment.gatewayPaymentId!, 'rfnd_unknown', 900); // not ours
      expect((await paymentOf(job.bookingId)).status).toBe('REFUND_PENDING');
    });

    it('a parts refund we only hear about from Razorpay closes the order and frees the part once', async () => {
      const { partId, orderId, gatewayPaymentId } = await paidOrder();
      expect(await stockOf(partId)).toBe(4);
      for (let i = 0; i < 2; i++) await refundMessage('refund.processed', gatewayPaymentId, 'rfnd_dash', 300);
      expect(await orderNow(orderId)).toMatchObject({ status: 'REFUNDED', refundedAt: expect.any(Date) });
      expect(await stockOf(partId)).toBe(5);

      const shipped = await paidOrder();
      await prisma.sparePartOrder.update({ where: { id: shipped.orderId }, data: { fulfillmentStatus: 'SHIPPED' } });
      await refundMessage('refund.processed', shipped.gatewayPaymentId, 'rfnd_part', 100); // only a part of it
      expect((await orderNow(shipped.orderId)).status).toBe('PAID');
      await refundMessage('refund.processed', shipped.gatewayPaymentId, 'rfnd_full', 300);
      expect((await orderNow(shipped.orderId)).status).toBe('REFUNDED');
      expect(await stockOf(shipped.partId)).toBe(4);
    });

    it('a parts refund that timed out after Razorpay made it is not undone', async () => {
      const { partId, orderId } = await paidOrder();
      const answer = jest.spyOn(gateway, 'findRefund').mockResolvedValueOnce(null).mockResolvedValueOnce({ refundId: 'rfnd_made', status: 'processed' });
      refundCall.mockRejectedValueOnce(new Error('timeout'));
      try {
        expect(await pressOrder(orderId)).toMatchObject({ status: 'REFUNDED', refundId: 'rfnd_made' });
      } finally {
        answer.mockRestore();
      }
      expect((await orderNow(orderId)).status).toBe('REFUNDED');
      expect(await stockOf(partId)).toBe(5);
    });

    it('Razorpay cannot be reached at all: the order waits for the check, and the customer is not told it is refunded', async () => {
      const { orderId } = await paidOrder();
      const told = jest.spyOn(app.get(NotificationsService), 'sendPushNotification');
      const answer = jest.spyOn(gateway, 'findRefund').mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('down'));
      refundCall.mockRejectedValueOnce(new Error('timeout'));
      try {
        expect(await pressOrder(orderId)).toMatchObject({ status: 'REFUNDED', refundId: null });
        await new Promise((r) => setTimeout(r, 200)); // the message is sent in the background
        expect(told.mock.calls.filter(([m]) => /refund/i.test(m.title))).toEqual([]);
      } finally {
        answer.mockRestore();
        told.mockRestore();
      }
      expect((await orderNow(orderId)).status).toBe('REFUNDED');
    });

    it('sent automatically and failed later: a cancelled order that was paid afterwards comes back too', async () => {
      env.REFUNDS_AUTOMATIC = true;
      const { orderId, gatewayOrderId } = await buy();
      await http().post(`${API}/spare-parts/orders/${orderId}/cancel`).set(as(customer));
      await captured(gatewayOrderId, 300);
      const { status, gatewayPaymentId } = await orderNow(orderId);
      expect({ status, gatewayPaymentId }).toEqual({ status: 'REFUNDED', gatewayPaymentId: expect.any(String) });
      await refundMessage('refund.failed', gatewayPaymentId!, 'rfnd_auto', 300);
      expect(await waiting(orderId)).toMatchObject({ lastTryFailed: true });
    });
  });

  describe('a cancelled parts order whose payment message never arrived', () => {
    const lostPayment = async () => {
      const { orderId, gatewayOrderId } = await buy();
      await http().post(`${API}/spare-parts/orders/${orderId}/cancel`).set(as(customer));
      jest.spyOn(app.get<PaymentGateway>(PAYMENT_GATEWAY) as Required<PaymentGateway>, 'fetchOrderPayments').mockImplementation(async (id: string) =>
        id === gatewayOrderId ? [{ id: `pay_lost_${orderId}`, order_id: id, amount: 30000, currency: 'INR', status: 'captured' }] : []);
      return orderId;
    };
    /** The app's own every-minute run may hold the lock at that moment, so try again. */
    const runJobUntil = async (orderId: string, done: () => Promise<boolean>) => {
      for (let i = 0; i < 10 && !(await done()); i++) {
        await prisma.sparePartOrder.update({ where: { id: orderId }, data: { updatedAt: new Date(Date.now() - 3_600_000) } });
        await app.get(PaymentReconcileService).reconcile();
        if (!(await done())) await new Promise((r) => setTimeout(r, 300));
      }
      return done();
    };

    it('is put on the list by the every-minute job; switched to automatic, the same job sends it', async () => {
      const orderId = await lostPayment();
      expect(await runJobUntil(orderId, async () => !!(await waiting(orderId)))).toBe(true);
      expect(refundCall).not.toHaveBeenCalled();
      env.REFUNDS_AUTOMATIC = true;
      const status = async () => (await prisma.sparePartOrder.findUniqueOrThrow({ where: { id: orderId } })).status;
      expect(await runJobUntil(orderId, async () => (await status()) === 'REFUNDED')).toBe(true);
    });
  });
});
