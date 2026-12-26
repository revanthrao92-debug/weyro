import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import {
  PAYMENT_GATEWAY,
  PaymentGateway,
  RefundPaymentResult,
} from './interfaces/payment-gateway.interface';
import {
  CreateOrderDto,
  VerifyPaymentDto,
} from './dto/payment.dto';
import { ReleasePaymentDto } from './dto/release-payment.dto';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import {
  validatePaymentTransition,
} from '../../common/state-machines/state-machines';
import { NotificationsService } from '../notifications/notifications.service';
import { refundCancelledSpareOrder, restockRefundedOrder, settleBookingPayment, settleSparePartOrderPayment } from './settle-payment';
import { env } from '../../config/env.config';
import { OWED_BOOKING_REFUND, OWED_PARTS_REFUND, refundPromise } from './refund-mode';
import { formatRupees } from '../../common/utils/money';
import { ensureCaptured } from './ensure-captured';


/** Refund rows recorded for partial refunds issued in the Razorpay dashboard. */
const PARTIAL_DASHBOARD_REFUND = 'gateway_dashboard_partial';
/** Audit action marking when a refund started waiting for an admin. */
const REFUND_WAITING = 'payment.refund_waiting';
/** Audit action of a refund that Razorpay refused or could not finish. */
const REFUND_FAILED = 'payment.refund_failed';
/** Audit action of a parts refund Razorpay says is done: nothing left to check. */
const REFUND_CONFIRMED = 'payment.refund_confirmed';
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly notifications: NotificationsService,
  ) {}

  async createOrder(dto: CreateOrderDto, user: AuthUserPayload) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: dto.bookingId },
      include: {
        payments: { orderBy: { createdAt: 'desc' } },
        quotation: true,
      },
    });

    if (!booking) {
      throw new NotFoundException(`Booking ${dto.bookingId} not found`);
    }

    if (
      user.role !== 'ADMIN' &&
      (!user.customerProfileId || booking.customerId !== user.customerProfileId)
    ) {
      throw new ForbiddenException('Only the booking customer can initiate payment');
    }

    if (!['CONFIRMED', 'PROVIDER_EN_ROUTE', 'IN_PROGRESS'].includes(booking.status)) {
      throw new ConflictException(
        'This booking is no longer accepting payment',
      );
    }

    let payment = booking.payments?.[0];
    if (!payment) {
      // Two Pay attempts at once (two devices, a retry) must not create two payment rows: the
      // second would hold a different gateway order, and paying the other one leaves the job stuck.
      // Locking the booking row makes the second caller wait, then reuse the first one's row.
      payment = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM "bookings" WHERE "id" = ${booking.id} FOR UPDATE`;
        const existing = await tx.payment.findFirst({
          where: { bookingId: booking.id },
          orderBy: { createdAt: 'desc' },
        });
        return (
          existing ??
          tx.payment.create({
            data: {
              bookingId: booking.id,
              amount: booking.quotation.totalCost,
              currency: 'INR',
              status: 'PENDING',
              method: 'UPI',
            },
          })
        );
      });
    }

    if (payment.status === 'CAPTURED') {
      throw new ConflictException('Payment for this booking has already been captured');
    }
    if (payment.status === 'RELEASED' || payment.status === 'REFUNDED') {
      throw new ConflictException('This payment is already finalised');
    }

    // Amount in paise (1 INR = 100 paise)
    const amountInPaise = Math.round(Number(payment.amount) * 100);

    // If order already created at gateway, return it
    if (payment.gatewayOrderId) {
      return {
        orderId: payment.gatewayOrderId,
        amount: Number(payment.amount),
        currency: payment.currency,
        keyId: env.RAZORPAY_KEY_ID || 'rzp_test_mock',
      };
    }

    const orderResult = await this.gateway.createOrder({
      amountInPaise,
      currency: payment.currency,
      receipt: `rcpt_${payment.id.substring(0, 8)}`,
      notes: {
        bookingId: booking.id,
        paymentId: payment.id,
        customerId: booking.customerId,
      },
    });

    // M6: two concurrent create-order calls both reach the gateway. Only the
    // first to save wins (conditional update on gatewayOrderId IS NULL); the
    // loser returns the winner's order, so the client never pays against an
    // order the database no longer references.
    const saved = await this.prisma.payment.updateMany({
      where: { id: payment.id, gatewayOrderId: null },
      data: { gatewayOrderId: orderResult.orderId },
    });
    if (saved.count === 0) {
      const current = await this.prisma.payment.findUniqueOrThrow({
        where: { id: payment.id },
      });
      this.logger.warn(
        `create-order race on payment ${payment.id}: discarding gateway order ${orderResult.orderId}, using ${current.gatewayOrderId}`,
      );
      return {
        orderId: current.gatewayOrderId as string,
        amount: Number(current.amount),
        currency: current.currency,
        keyId: env.RAZORPAY_KEY_ID || 'rzp_test_mock',
      };
    }

    return {
      orderId: orderResult.orderId,
      amount: Number(payment.amount),
      currency: payment.currency,
      keyId: env.RAZORPAY_KEY_ID || 'rzp_test_mock',
    };
  }

  async verifyPayment(dto: VerifyPaymentDto, user: AuthUserPayload) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: dto.bookingId },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });

    if (!booking) {
      throw new NotFoundException(`Booking ${dto.bookingId} not found`);
    }

    if (
      user.role !== 'ADMIN' &&
      (!user.customerProfileId || booking.customerId !== user.customerProfileId)
    ) {
      throw new ForbiddenException('Only the booking customer can verify payment');
    }

    const payment =
      booking.payments?.find((p) => p.gatewayOrderId === dto.orderId) ?? booking.payments?.[0];
    if (!payment) {
      throw new NotFoundException(`Payment record for booking ${dto.bookingId} not found`);
    }

    // Idempotent success if already captured
    if (payment.status === 'CAPTURED') {
      // Paid, but the job is off: the money goes back, so never answer "paid".
      if (booking.status === 'CANCELLED') throw new ConflictException(`This booking was cancelled. ${refundPromise()}`);
      return { status: 'ALREADY_CAPTURED', payment };
    }

    if (payment.gatewayOrderId && payment.gatewayOrderId !== dto.orderId) {
      throw new BadRequestException('Mismatched gateway order ID');
    }

    // Verify cryptographic signature
    const isValid = this.gateway.verifyPaymentSignature({
      orderId: dto.orderId,
      paymentId: dto.paymentId,
      signature: dto.signature,
    });

    if (!isValid) {
      throw new BadRequestException('Invalid payment signature verification failed');
    }

    // H2: server-to-server binding — fetch the payment from Razorpay and
    // assert it really belongs to this order and this amount before touching
    // local state. A signature alone does not bind the amount.
    let remote;
    try {
      remote = await this.gateway.fetchPayment(dto.paymentId);
    } catch (err: any) {
      throw new BadRequestException(
        `Unable to confirm payment with the gateway: ${err?.message ?? 'fetch failed'}`,
      );
    }

    if (this.gateway.supportsServerBinding()) {
      const localMinor = Math.round(Number(payment.amount) * 100);
      if (
        remote.order_id !== dto.orderId ||
        remote.order_id !== payment.gatewayOrderId ||
        remote.amount !== localMinor ||
        remote.currency !== payment.currency
      ) {
        this.logger.warn(
          `Rejected client verify for payment ${payment.id}: gateway amount/currency/order mismatch`,
        );
        throw new BadRequestException(
          'Gateway payment amount or order does not match this record',
        );
      }
      // M4: `authorized` is NOT paid. Capture it for exactly the amount we expect,
      // and only settle once the gateway reports `captured`.
      try {
        remote = await ensureCaptured(this.gateway, remote, localMinor, payment.currency);
      } catch (err: any) {
        throw new BadRequestException(err?.message ?? 'Gateway payment is not captured');
      }
    }

    // STEP 1: single shared, idempotent settlement (same fn the webhook
    // uses). A racing webhook claim is a safe no-op, not an error.
    const settleResult = await this.prisma.$transaction(async (tx) =>
      settleBookingPayment(tx, { paymentId: payment.id }, {
        gatewayPaymentId: dto.paymentId,
        gatewayOrderId: dto.orderId,
      }),
    );
    if (await this.refundIfBookingCancelled(payment.id)) {
      throw new ConflictException(
        `This booking was cancelled before the payment finished. ${refundPromise()}`,
      );
    }

    if (!settleResult.applied) {
      const settledRow = await this.prisma.payment.findUniqueOrThrow({
        where: { id: payment.id },
      });
      return {
        status: settleResult.alreadySettled ? 'ALREADY_CAPTURED' : 'IDEMPOTENT_NOOP',
        payment: settledRow,
      };
    }

    const settledPayment = await this.prisma.payment.findUniqueOrThrow({
      where: { id: payment.id },
    });

    return {
      status: 'CAPTURED',
      payment: settledPayment,
    };
  }

  async handleWebhook(rawBody: string | Buffer, signature: string, payload: any, headerEventId?: string) {
    if (!signature) {
      throw new BadRequestException('Missing webhook signature');
    }

    const isValid = this.gateway.verifyWebhookSignature(rawBody, signature);
    if (!isValid) {
      this.logger.warn('Rejected webhook with invalid HMAC SHA256 signature');
      throw new BadRequestException('Invalid webhook signature');
    }

    // Razorpay sends the event's id only in the x-razorpay-event-id header.
    const eventId = headerEventId || payload?.id;
    if (typeof eventId !== 'string' || eventId.length === 0) {
      throw new BadRequestException(
        'Webhook payload is missing a gateway event id',
      );
    }
    const eventType = payload?.event;

    // Idempotency check: duplicate event check
    const existingEvent = await this.prisma.webhookEvent.findUnique({
      where: { eventId },
    });

    if (existingEvent) {
      this.logger.log(`Ignoring duplicate webhook event: ${eventId} (${eventType})`);
      return { status: 'ignored', reason: 'duplicate', eventId };
    }

    // STEP 4: amount/currency validation happens AFTER the event row is persisted.
    // Mismatched webhooks are stored with outcome 'rejected' AND answered with a
    // 200 no-op (Razorpay stops retrying them). Legit ones proceed, and if the
    // handler below throws the row is retried next cycle (outcome stamped then).

    // Record webhook event FIRST (returns 200 semantics started here)
    try {
      await this.prisma.webhookEvent.create({
        data: {
          eventId,
          provider: 'RAZORPAY',
          eventType: eventType || 'unknown',
          payload: payload as never,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        this.logger.log(`Ignoring concurrently recorded webhook: ${eventId}`);
        return { status: 'ignored', reason: 'duplicate', eventId };
      }
      throw err; // Booking the event failed — 500 so Razorpay retries and the row eventually lands.
    }

    // STEP 4 — amount/currency binding AFTER persistence (never rejects the
    // request — mismatches are permanently recorded as outcome=rejected and
    // Razorpay retries are then no-ops because the event id row exists).
    let moneyRejected: string | null = null;
    if (eventType === 'payment.captured') {
      const entity = payload?.payload?.payment?.entity;
      const orderId = entity?.order_id;

      if (orderId) {
        const payment = await this.prisma.payment.findUnique({
          where: { gatewayOrderId: orderId },
        });

        const sparePartOrder = payment
          ? null
          : await this.prisma.sparePartOrder.findUnique({
              where: { gatewayOrderId: orderId },
            });

        if (payment) {
          const expectedMinorUnits = Math.round(Number(payment.amount) * 100);
          if (
            Number(entity.amount) !== expectedMinorUnits ||
            entity.currency !== payment.currency
          ) {
            moneyRejected = `amount/currency mismatch for payment ${payment.id}`;
          }
        } else if (sparePartOrder) {
          const expectedMinorUnits = Math.round(
            Number(sparePartOrder.totalAmount) * 100,
          );
          if (
            Number(entity.amount) !== expectedMinorUnits ||
            entity.currency !== sparePartOrder.currency
          ) {
            moneyRejected = `amount/currency mismatch for spare part order ${sparePartOrder.id}`;
          }
        }
      }
    }

    if (moneyRejected) {
      this.logger.warn(`Webhook ${eventId} recorded as rejected: ${moneyRejected}`);
      await this.prisma.webhookEvent.update({
        where: { eventId },
        data: { eventType: `${eventType || 'unknown'}#rejected` },
      });
      return { status: 'ignored', reason: moneyRejected, eventId };
    }

    this.logger.log(`Processing verified webhook event: ${eventId} (${eventType})`);

    // Process event types. If handling fails, remove the dedupe row so the
    // gateway's retry actually reprocesses the event instead of being ignored
    // as a duplicate. Settlement claims are idempotent.
    try {
      switch (eventType) {
      case 'payment.captured': {
        const orderId = payload.payload?.payment?.entity?.order_id;
        const gatewayPaymentId = payload.payload?.payment?.entity?.id;

        if (orderId) {
          const payment = await this.prisma.payment.findUnique({
            where: { gatewayOrderId: orderId },
          });

          if (payment && payment.status !== 'CAPTURED') {
            validatePaymentTransition(payment.status, 'CAPTURED', 'SYSTEM');
            // M5: the SAME idempotent claim /payments/verify uses. Racing
            // webhook duplicates or a client verify cannot double-apply it.
            const settled = await this.prisma.$transaction((tx) =>
              settleBookingPayment(tx, { paymentId: payment.id }, {
                gatewayPaymentId: gatewayPaymentId || payment.gatewayPaymentId || '',
                gatewayOrderId: orderId,
              }),
            );
            if (settled.applied) {
              this.logger.log(`Payment ${payment.id} transitioned to CAPTURED via webhook`);
              await this.refundIfBookingCancelled(payment.id);
            } else {
              this.logger.warn(
                `Webhook ${eventId}: payment ${payment.id} already transitioned concurrently — skipping capture`,
              );
            }
          }

          // Spare-part orders are settled by the same captured event when no
          // booking payment owns the gateway order id.
          if (!payment) {
            const sparePartOrder = await this.prisma.sparePartOrder.findUnique({
              where: { gatewayOrderId: orderId },
              select: {
                id: true,
                sparePartId: true,
                quantity: true,
                status: true,
                totalAmount: true,
              },
            });

            if (sparePartOrder && sparePartOrder.status === 'CANCELLED') {
              await this.refundCancelledSpareOrder(
                sparePartOrder.id,
                gatewayPaymentId,
                sparePartOrder.totalAmount,
              );
            }

            // FAILED too: a later attempt on the same Razorpay order can still capture.
            if (sparePartOrder && (sparePartOrder.status === 'PENDING' || sparePartOrder.status === 'FAILED')) {
              const settled = await this.prisma.$transaction((tx) =>
                settleSparePartOrderPayment(
                  tx,
                  {
                    orderId: sparePartOrder.id,
                    sparePartId: sparePartOrder.sparePartId,
                    quantity: sparePartOrder.quantity,
                  },
                  { gatewayPaymentId, gatewayOrderId: orderId },
                ),
              );
              this.logger.log(
                `Spare part order ${sparePartOrder.id} settled via webhook (${settled.status ?? 'no-op'})`,
              );
              if (settled.outOfStock) {
                await this.refundCancelledSpareOrder(sparePartOrder.id, gatewayPaymentId, sparePartOrder.totalAmount, 'sold_out_after_capture');
              }
            }
          }
        }
        break;
      }

      case 'payment.failed': {
        const orderId = payload.payload?.payment?.entity?.order_id;
        if (orderId) {
          const payment = await this.prisma.payment.findUnique({
            where: { gatewayOrderId: orderId },
          });

          if (payment && payment.status === 'PENDING') {
            validatePaymentTransition(payment.status, 'FAILED', 'SYSTEM');
            // Only while still PENDING: a second attempt may have been paid since the read above.
            await this.prisma.payment.updateMany({
              where: { id: payment.id, status: 'PENDING' },
              data: { status: 'FAILED' },
            });
            this.logger.warn(`Payment ${payment.id} transitioned to FAILED via webhook`);
          }

          if (!payment) {
            const failedOrders = await this.prisma.sparePartOrder.updateMany({
              where: { gatewayOrderId: orderId, status: 'PENDING' },
              data: { status: 'FAILED' },
            });
            if (failedOrders.count > 0) {
              this.logger.warn(
                `Spare part order(s) for gateway order ${orderId} transitioned to FAILED via webhook`,
              );
            }
          }
        }
        break;
      }

      case 'refund.processed': {
        await this.handleRefundProcessed(eventId, payload.payload?.refund?.entity);
        break;
      }

      case 'refund.failed': {
        await this.handleRefundFailed(eventId, payload.payload?.refund?.entity);
        break;
      }

        default:
          this.logger.log(`Unhandled webhook event type: ${eventType}`);
          break;
      }
    } catch (error) {
      await this.prisma.webhookEvent
        .deleteMany({ where: { eventId } })
        .catch(() => undefined);
      throw error;
    }

    return { status: 'processed', eventId, eventType };
  }

  /** Paise already returned by partial refunds made in the gateway dashboard. */
  private async partialRefundedPaise(paymentId: string, exceptGatewayRefundId?: string): Promise<number> {
    const sum = await this.prisma.refund.aggregate({
      where: {
        paymentId,
        reason: PARTIAL_DASHBOARD_REFUND,
        status: 'PROCESSED',
        ...(exceptGatewayRefundId ? { NOT: { gatewayRefundId: exceptGatewayRefundId } } : {}),
      },
      _sum: { amount: true },
    });
    return Math.round(Number(sum._sum.amount ?? 0) * 100);
  }

  /**
   * A payment can be captured after its booking was cancelled (the checkout page was still open,
   * or the webhook arrived late). Refund those, once: only payments that never had a refund
   * attempt, so a refund that failed stays with support instead of being retried forever.
   * Called after every settlement and by the reconcile job. Returns how many it refunded, or with
   * manual refunds how many wait for an admin.
   */
  async refundIfBookingCancelled(paymentId?: string): Promise<number> {
    const rows = await this.prisma.payment.findMany({
      where: {
        ...(paymentId ? { id: paymentId } : {}),
        status: 'CAPTURED',
        deletedAt: null,
        // No refund attempt of ours yet; a partial refund made in the gateway dashboard doesn't
        // count (the rest is still owed: refundCapturedBookingPayment refunds what is left).
        refunds: { every: { reason: PARTIAL_DASHBOARD_REFUND } },
        booking: { status: 'CANCELLED' },
      },
      select: { id: true },
      take: 20,
    });
    if (!env.REFUNDS_AUTOMATIC) return rows.length;
    for (const row of rows) {
      this.logger.warn(`Payment ${row.id} was captured after its booking was cancelled: refunding`);
      await this.refundCapturedBookingPayment(row.id, { reason: 'paid_after_cancel' });
    }
    return rows.length;
  }

  /**
   * Refunds the owner still has to send: money we hold for a cancelled job or parts order, oldest first.
   * Waiting since the every-minute job first saw it (its `payment.refund_waiting` audit row); a refund
   * that failed afterwards needs a new alert.
   */
  async refundsWaiting() {
    const customer = { select: { firstName: true, lastName: true } } as const;
    // shortcut: oldest 200 of each, page it if that many ever wait at once.
    const [payments, orders] = await Promise.all([
      this.prisma.payment.findMany({
        // Also a refund that failed on a job that wasn't cancelled: the customer was told it was sent.
        where: { OR: [OWED_BOOKING_REFUND, { status: 'CAPTURED', deletedAt: null, refunds: { some: { status: 'FAILED' } } }] },
        orderBy: { createdAt: 'asc' },
        take: 200,
        select: {
          id: true,
          bookingId: true,
          amount: true,
          updatedAt: true,
          refunds: { select: { amount: true, status: true, reason: true } },
          booking: { select: { ref: true, status: true, customer, quotation: { select: { request: { select: { title: true } } } } } },
        },
      }),
      this.prisma.sparePartOrder.findMany({
        where: OWED_PARTS_REFUND,
        orderBy: { createdAt: 'asc' },
        take: 200,
        select: { id: true, ref: true, totalAmount: true, updatedAt: true, customer, sparePart: { select: { name: true } } },
      }),
    ]);
    const seen = await this.prisma.auditLog.findMany({
      where: {
        action: { in: [REFUND_WAITING, REFUND_FAILED] },
        entityId: { in: [...payments, ...orders].map((row) => row.id) },
      },
      orderBy: { createdAt: 'asc' },
      select: { action: true, entityId: true, createdAt: true },
    });
    const since = new Map<string | null, Date>();
    const alerted = new Set<string | null>();
    const failed = new Set<string | null>();
    for (const row of seen) {
      if (row.action === REFUND_FAILED) {
        failed.add(row.entityId);
        alerted.delete(row.entityId);
      } else {
        alerted.add(row.entityId);
        if (!since.has(row.entityId)) since.set(row.entityId, row.createdAt);
      }
    }
    const name = (c: { firstName: string; lastName: string | null }) => `${c.firstName} ${c.lastName ?? ''}`.trim();
    const rows = [
      ...payments.map((p) => ({
        kind: 'booking' as const,
        id: p.id,
        targetId: p.bookingId, // what POST /admin/bookings/:id/refund takes
        ref: p.booking.ref,
        title: p.booking.quotation.request.title,
        customerName: name(p.booking.customer),
        // Less what was already returned from the Razorpay dashboard.
        amount: p.refunds
          .filter((r) => r.status === 'PROCESSED' && r.reason === PARTIAL_DASHBOARD_REFUND)
          .reduce((left, r) => left - Number(r.amount), Number(p.amount)),
        reason:
          p.booking.status === 'CANCELLED'
            ? 'The job was cancelled after the customer paid.'
            : 'A refund was sent for this job, but it failed.',
        updatedAt: p.updatedAt,
      })),
      ...orders.map((o) => ({
        kind: 'order' as const,
        id: o.id,
        targetId: o.id,
        ref: o.ref,
        title: o.sparePart.name,
        customerName: name(o.customer),
        amount: Number(o.totalAmount),
        reason: failed.has(o.id)
          ? 'A refund was sent for this order, but it failed.'
          : 'The order was cancelled or sold out while the customer was paying.',
        updatedAt: o.updatedAt,
      })),
    ];
    return rows
      .map(({ updatedAt, ...row }) => {
        const waitingSince = since.get(row.id) ?? updatedAt;
        return {
          ...row,
          lastTryFailed: failed.has(row.id),
          alerted: alerted.has(row.id),
          waitingSince: waitingSince.toISOString(),
          overdue: Date.now() - waitingSince.getTime() > 24 * 60 * 60_000,
        };
      })
      .sort((a, b) => a.waitingSince.localeCompare(b.waitingSince));
  }

  /**
   * Tells the admins about each refund that starts waiting, once, and again if a try to send it failed.
   * Run by the every-minute job, so it does not matter which path cancelled or settled it. The audit row
   * and the alerts are saved together.
   */
  async alertWaitingRefunds(): Promise<void> {
    // Automatic refunds: only the ones that failed need a person.
    const fresh = (await this.refundsWaiting()).filter(
      (row) => !row.alerted && (row.lastTryFailed || !env.REFUNDS_AUTOMATIC),
    );
    if (fresh.length === 0) return;
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', isActive: true, deletedAt: null },
      select: { id: true },
    });
    await this.prisma.$transaction([
      this.prisma.auditLog.createMany({
        data: fresh.map((row) => ({
          action: REFUND_WAITING,
          entityType: row.kind === 'booking' ? 'Payment' : 'SparePartOrder',
          entityId: row.id,
          newValues: { amount: row.amount },
        })),
      }),
      this.prisma.outboxEvent.createMany({
        data: fresh.flatMap((row) =>
          admins.map((admin) => ({
            type: 'payment.refund_waiting',
            payload: {
              userId: admin.id,
              title: `${row.lastTryFailed ? 'Refund failed' : 'Refund to approve'}: ${formatRupees(row.amount)}`,
              body: `${row.ref}. ${row.reason}`,
              data: { type: 'REFUND_WAITING' },
            },
          })),
        ),
      }),
    ]);
  }

  /**
   * M3: refund a CAPTURED booking payment (e.g. the booking was cancelled
   * after the customer paid). Records a Refund row, asks the gateway to
   * refund, and leaves the payment in REFUND_PENDING until the
   * `refund.processed` webhook confirms. If the gateway refuses, nothing left
   * the account: the payment goes back to CAPTURED and the failure is logged
   * and audited so support can follow up. Never throws.
   */
  async refundCapturedBookingPayment(
    paymentId: string,
    opts: { reason: string; actorId?: string; actorRole?: string },
  ): Promise<{ status: 'REFUND_PENDING' | 'REFUNDED' | 'FAILED' | 'SKIPPED'; refundId?: string }> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.status !== 'CAPTURED') {
      return { status: 'SKIPPED' };
    }
    // What is left after partial refunds made in the gateway dashboard (usually the whole amount).
    const amountInPaise = Math.round(Number(payment.amount) * 100) - (await this.partialRefundedPaise(payment.id));
    if (amountInPaise <= 0) return { status: 'SKIPPED' };

    // Claim: only one caller may move CAPTURED -> REFUND_PENDING.
    const refundRow = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, status: 'CAPTURED' },
        data: { status: 'REFUND_PENDING' },
      });
      if (claimed.count === 0) return null;
      return tx.refund.create({
        data: {
          paymentId: payment.id,
          amount: amountInPaise / 100,
          currency: payment.currency,
          reason: opts.reason,
        },
      });
    });
    if (!refundRow) return { status: 'SKIPPED' };

    try {
      if (!payment.gatewayPaymentId) {
        throw new Error('payment has no gateway payment id');
      }
      // Reuse a refund a timed-out earlier attempt already created.
      const existing = await this.gateway.findRefund?.(payment.gatewayPaymentId, amountInPaise, await this.countedRefundIds(payment.id));
      const result =
        existing ??
        (await this.gateway.refundPayment({
          paymentId: payment.gatewayPaymentId,
          amountInPaise,
          notes: { paymentId: payment.id, bookingId: payment.bookingId, reason: opts.reason },
        }));

      await this.prisma.refund.update({
        where: { id: refundRow.id },
        data: { gatewayRefundId: result.refundId },
      });
      await this.auditRefundRequested(payment.id, result.refundId, amountInPaise, opts);
      this.logger.log(
        `Refund ${result.refundId} requested for payment ${payment.id} (${opts.reason}); awaiting webhook`,
      );

      // The mock gateway never sends webhooks, so confirm immediately in dev.
      if (!this.gateway.supportsServerBinding()) {
        await this.confirmRefund(refundRow.id, payment.id);
        return { status: 'REFUNDED', refundId: refundRow.id };
      }
      return { status: 'REFUND_PENDING', refundId: refundRow.id };
    } catch (error) {
      const message = (error as Error).message;
      // A timeout can come AFTER Razorpay made the refund. Only roll back when Razorpay confirms no
      // refund exists; otherwise stay REFUND_PENDING for the webhook. Rolling back a refund that
      // happened would allow a second refund, or paying the provider money already returned.
      const made =
        payment.gatewayPaymentId &&
        (await this.gateway
          .findRefund?.(payment.gatewayPaymentId, amountInPaise, await this.countedRefundIds(payment.id))
          .catch(() => 'unknown' as const));
      if (made) {
        if (made !== 'unknown') {
          await this.prisma.refund.update({ where: { id: refundRow.id }, data: { gatewayRefundId: made.refundId } });
        }
        // Lifecycle #28: this path asked for a refund too, so it leaves the same audit row.
        await this.auditRefundRequested(payment.id, made === 'unknown' ? null : made.refundId, amountInPaise, opts);
        this.logger.warn(
          `Refund for payment ${payment.id} errored (${message}) but ${made === 'unknown' ? 'Razorpay could not be checked' : 'Razorpay has it'}; left REFUND_PENDING`,
        );
        return { status: 'REFUND_PENDING', refundId: refundRow.id };
      }
      await this.failRefund(refundRow.id, payment.id, message, opts);
      return { status: 'FAILED', refundId: refundRow.id };
    }
  }

  /** Refunds of this payment already counted as done (half refunded in the dashboard): never this one. */
  private async countedRefundIds(paymentId: string): Promise<string[]> {
    const rows = await this.prisma.refund.findMany({
      where: { paymentId, status: 'PROCESSED', gatewayRefundId: { not: null } },
      select: { gatewayRefundId: true },
    });
    return rows.map((row) => row.gatewayRefundId!);
  }

  /** Audit row for a refund we asked the gateway for: the amount actually refunded (lifecycle #27). */
  private async auditRefundRequested(
    paymentId: string,
    refundId: string | null,
    amountInPaise: number,
    opts: { reason: string; actorId?: string; actorRole?: string },
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: opts.actorId,
        actorRole: opts.actorRole,
        action: 'payment.refund_requested',
        entityType: 'Payment',
        entityId: paymentId,
        newValues: { refundId, amount: amountInPaise / 100, reason: opts.reason },
      },
    });
  }

  /** Refund confirmed: Refund PROCESSED, payment REFUND_PENDING -> REFUNDED. */
  private async confirmRefund(refundId: string, paymentId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.refund.updateMany({
        where: { id: refundId, status: { in: ['PENDING', 'FAILED'] } },
        data: { status: 'PROCESSED', failureReason: null },
      });
      await tx.payment.updateMany({
        where: { id: paymentId, status: 'REFUND_PENDING' },
        data: { status: 'REFUNDED' },
      });
    });
  }

  /** Refund failed: Refund FAILED, payment REFUND_PENDING -> CAPTURED, loud log + audit. */
  private async failRefund(
    refundId: string,
    paymentId: string,
    reason: string,
    actor?: { actorId?: string; actorRole?: string },
  ): Promise<void> {
    const failed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.refund.updateMany({
        where: { id: refundId, status: 'PENDING' },
        data: { status: 'FAILED', failureReason: reason.slice(0, 500) },
      });
      // A repeated message about an old try: a newer refund may be on its way.
      if (count === 0) return false;
      await tx.payment.updateMany({
        where: { id: paymentId, status: 'REFUND_PENDING' },
        data: { status: 'CAPTURED' },
      });
      await tx.auditLog.create({
        data: {
          actorId: actor?.actorId,
          actorRole: actor?.actorRole,
          action: REFUND_FAILED,
          entityType: 'Payment',
          entityId: paymentId,
          newValues: { refundId, reason: reason.slice(0, 500) },
        },
      });
      return true;
    });
    if (!failed) return;
    this.logger.error(
      `Refund ${refundId} for payment ${paymentId} FAILED (${reason}). The customer was NOT refunded — manual follow-up required.`,
    );
  }

  /** `refund.processed` webhook: confirm our refund, or record one made outside the API. */
  private async handleRefundProcessed(eventId: string, refundEntity: any): Promise<void> {
    const gatewayRefundId: string | undefined = refundEntity?.id;
    const gatewayPaymentId: string | undefined = refundEntity?.payment_id;
    if (!gatewayPaymentId) return;

    const payment = await this.prisma.payment.findFirst({ where: { gatewayPaymentId } });
    if (!payment) return this.partsRefundDone(gatewayPaymentId, refundEntity);
    if (!['CAPTURED', 'REFUND_PENDING'].includes(payment.status)) return;

    const refundMinorUnits = Number(refundEntity?.amount);
    // Compared with what is left after earlier partial dashboard refunds (not this one, on redelivery).
    const capturedMinorUnits =
      Math.round(Number(payment.amount) * 100) - (await this.partialRefundedPaise(payment.id, gatewayRefundId));
    if (
      !Number.isFinite(refundMinorUnits) ||
      refundMinorUnits > capturedMinorUnits ||
      refundEntity?.currency !== payment.currency
    ) {
      this.logger.warn(
        `Rejected refund ${eventId}: amount/currency mismatch for payment ${payment.id}`,
      );
      return;
    }
    if (refundMinorUnits < capturedMinorUnits) {
      // Record it (once per gateway refund) so releasePayment's refund total sees it and never pays
      // the provider the full captured amount. The payment itself stays CAPTURED.
      // Keyed on the gateway refund id (Razorpay always sends one): without it a redelivery could
      // not be told apart and would count the refund twice.
      if (!gatewayRefundId) {
        this.logger.error(`Partial refund ${eventId} for payment ${payment.id} has no refund id — not recorded, check manually`);
        return;
      }
      // Upsert: two overlapping deliveries of the same refund can't both insert (unique gatewayRefundId).
      await this.prisma.refund.upsert({
        where: { gatewayRefundId },
        update: {},
        create: {
          paymentId: payment.id,
          amount: refundMinorUnits / 100,
          currency: payment.currency,
          gatewayRefundId,
          status: 'PROCESSED',
          reason: PARTIAL_DASHBOARD_REFUND,
        },
      });
      this.logger.warn(
        `Partial refund ${eventId} for payment ${payment.id} (${refundMinorUnits}/${capturedMinorUnits}) recorded — local status left ${payment.status}`,
      );
      return;
    }

    // Our own refund (matched by gateway id, else the open one for this payment)
    // or one issued from the gateway dashboard (recorded now for the audit trail).
    let refund =
      (gatewayRefundId
        ? await this.prisma.refund.findUnique({ where: { gatewayRefundId } })
        : null) ??
      (await this.prisma.refund.findFirst({
        where: { paymentId: payment.id, status: 'PENDING' },
        orderBy: { createdAt: 'desc' },
      }));
    if (!refund) {
      refund = await this.prisma.refund.create({
        data: {
          paymentId: payment.id,
          amount: payment.amount,
          currency: payment.currency,
          gatewayRefundId,
          reason: 'gateway_dashboard',
        },
      });
    } else if (gatewayRefundId && !refund.gatewayRefundId) {
      await this.prisma.refund.update({
        where: { id: refund.id },
        data: { gatewayRefundId },
      });
    }

    // CAPTURED -> REFUND_PENDING (dashboard refund) is a legal step on the way.
    if (payment.status === 'CAPTURED') {
      await this.prisma.payment.updateMany({
        where: { id: payment.id, status: 'CAPTURED' },
        data: { status: 'REFUND_PENDING' },
      });
    }
    await this.confirmRefund(refund.id, payment.id);
    this.logger.log(`Payment ${payment.id} transitioned to REFUNDED via webhook`);
  }

  /** Our full refund of a parts order; a partial one made in the dashboard changes nothing here. */
  private async partsOrderFullyRefunded(gatewayPaymentId: string, refundEntity: any) {
    const order = await this.prisma.sparePartOrder.findFirst({
      where: { gatewayPaymentId, status: { in: ['PAID', 'CANCELLED', 'REFUNDED'] } },
      select: { id: true, status: true, fulfillmentStatus: true, sparePartId: true, quantity: true, totalAmount: true, currency: true },
    });
    const full = order && Number(refundEntity?.amount) === Math.round(Number(order.totalAmount) * 100);
    return full && refundEntity?.currency === order.currency ? order : null;
  }

  /**
   * Razorpay says a parts order's money went back: ours, or one made in its dashboard. An order that did
   * not know yet is closed, so the dealer can't ship a part that was refunded.
   */
  private async partsRefundDone(gatewayPaymentId: string, refundEntity: any): Promise<void> {
    const order = await this.partsOrderFullyRefunded(gatewayPaymentId, refundEntity);
    if (!order) return;
    await this.prisma.$transaction(async (tx) => {
      if (order.status !== 'REFUNDED') {
        const { count } = await tx.sparePartOrder.updateMany({
          where: { id: order.id, status: order.status, fulfillmentStatus: order.fulfillmentStatus },
          data: { status: 'REFUNDED', refundedAt: new Date() },
        });
        // Changed at this moment: fail, so Razorpay sends the message again.
        if (count === 0) throw new ConflictException(`Parts order ${order.id} changed while its refund was recorded`);
        if (order.status === 'PAID') await restockRefundedOrder(tx, order);
      }
      await tx.auditLog.create({
        data: { action: REFUND_CONFIRMED, entityType: 'SparePartOrder', entityId: order.id, newValues: { refundId: refundEntity?.id ?? null } },
      });
    });
  }

  /**
   * A parts refund that did not happen. The order goes back to "cancelled, money owed"
   * (OWED_PARTS_REFUND), so it returns to the admin's list; no stock moves and it is no sale.
   */
  private async reopenPartsRefund(orderId: string, reason: string): Promise<void> {
    const reopened = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.sparePartOrder.updateMany({
        where: { id: orderId, status: 'REFUNDED' },
        data: { status: 'CANCELLED', refundedAt: null, paidAt: null },
      });
      if (count === 0) return false;
      await tx.auditLog.create({
        data: { action: REFUND_FAILED, entityType: 'SparePartOrder', entityId: orderId, newValues: { reason: reason.slice(0, 500) } },
      });
      return true;
    });
    if (reopened) this.logger.error(`Refund for parts order ${orderId} FAILED (${reason}). The customer was NOT refunded.`);
  }

  /**
   * Refunds asked for but never confirmed (Razorpay timed out, its message was lost, or the server stopped
   * halfway): ask Razorpay. Done → confirmed; still on its way → asked again in 15 minutes; no such
   * refund → back to the list.
   */
  async checkUnconfirmedRefunds(): Promise<void> {
    const gateway = this.gateway;
    if (!gateway.supportsServerBinding() || !gateway.findRefund) return;
    const cutoff = new Date(Date.now() - 15 * 60_000);
    const check = async (
      what: string,
      find: () => Promise<RefundPaymentResult | null>,
      then: { done: (refundId: string) => Promise<unknown>; none: () => Promise<unknown>; later: () => Promise<unknown> },
    ) => {
      try {
        const found = await find();
        if (!found) await then.none();
        else if (found.status === 'processed') await then.done(found.refundId);
        else await then.later();
      } catch (error) {
        this.logger.error(`Could not check refund of ${what}: ${(error as Error).message}`);
        await then.later().catch(() => undefined);
      }
    };

    const rows = await this.prisma.refund.findMany({
      where: { status: 'PENDING', updatedAt: { lt: cutoff }, payment: { status: 'REFUND_PENDING' } },
      orderBy: { updatedAt: 'asc' },
      take: 20,
      select: { id: true, amount: true, paymentId: true, payment: { select: { gatewayPaymentId: true } } },
    });
    for (const row of rows) {
      await check(
        `payment ${row.paymentId}`,
        async () =>
          row.payment.gatewayPaymentId
            ? gateway.findRefund!(
                row.payment.gatewayPaymentId,
                Math.round(Number(row.amount) * 100),
                await this.countedRefundIds(row.paymentId),
              )
            : null,
        {
          done: () => this.confirmRefund(row.id, row.paymentId),
          none: () => this.failRefund(row.id, row.paymentId, 'Razorpay has no such refund'),
          later: () => this.prisma.refund.update({ where: { id: row.id }, data: { updatedAt: new Date() } }),
        },
      );
    }

    // Parts orders keep no Refund row: a confirmed one has a REFUND_CONFIRMED audit row instead.
    const orders = await this.prisma.$queryRaw<{ id: string; gatewayPaymentId: string; totalAmount: Prisma.Decimal }[]>`
      SELECT o.id, o."gatewayPaymentId", o."totalAmount" FROM spare_part_orders o
      WHERE o.status = 'REFUNDED' AND o."gatewayPaymentId" IS NOT NULL AND o."updatedAt" < (${cutoff}::timestamptz AT TIME ZONE 'UTC')
        AND NOT EXISTS (
          SELECT 1 FROM audit_logs a
          WHERE a."entityType" = 'SparePartOrder' AND a."entityId" = o.id AND a.action = ${REFUND_CONFIRMED})
      ORDER BY o."updatedAt" LIMIT 20`;
    for (const order of orders) {
      await check(
        `parts order ${order.id}`,
        () => gateway.findRefund!(order.gatewayPaymentId, Math.round(Number(order.totalAmount) * 100)),
        {
          done: (refundId) =>
            this.prisma.auditLog.create({
              data: { action: REFUND_CONFIRMED, entityType: 'SparePartOrder', entityId: order.id, newValues: { refundId } },
            }),
          none: () => this.reopenPartsRefund(order.id, 'Razorpay has no such refund'),
          later: () => this.prisma.sparePartOrder.update({ where: { id: order.id }, data: { updatedAt: new Date() } }),
        },
      );
    }
  }

  /** `refund.failed` webhook: the customer was not refunded. */
  private async handleRefundFailed(eventId: string, refundEntity: any): Promise<void> {
    const gatewayRefundId: string | undefined = refundEntity?.id;
    const gatewayPaymentId: string | undefined = refundEntity?.payment_id;

    const refund =
      (gatewayRefundId
        ? await this.prisma.refund.findUnique({ where: { gatewayRefundId } })
        : null) ??
      (gatewayPaymentId
        ? await this.prisma.refund.findFirst({
            // Without an id of its own yet; one with another id is a different refund.
            where: { payment: { gatewayPaymentId }, status: 'PENDING', gatewayRefundId: null },
            orderBy: { createdAt: 'desc' },
          })
        : null);
    if (!refund) {
      const order = gatewayPaymentId ? await this.partsOrderFullyRefunded(gatewayPaymentId, refundEntity) : null;
      if (order?.status === 'REFUNDED') {
        // A late message about an old try: the money went back with a newer one.
        const newer = await this.gateway.findRefund?.(gatewayPaymentId!, Number(refundEntity.amount), [gatewayRefundId ?? '']);
        if (!newer) {
          await this.reopenPartsRefund(order.id, String(refundEntity?.error_description || refundEntity?.status || 'refund.failed webhook'));
        }
        return;
      }
      this.logger.warn(`Refund failure ${eventId} matches no known refund — ignoring`);
      return;
    }
    await this.failRefund(
      refund.id,
      refund.paymentId,
      refundEntity?.error_description || refundEntity?.status || 'refund.failed webhook',
    );
  }

  /**
   * Release captured payment funds to the provider (escrow payout).
   * Only ADMIN or SYSTEM can trigger a release. Requires payment to be CAPTURED.
   */
  /**
   * A capture can arrive after the customer cancelled the order. Refund it
   * once, reusing an existing gateway refund if a previous retry succeeded.
   */
  private async refundCancelledSpareOrder(
    orderId: string,
    gatewayPaymentId: string | undefined,
    amount: unknown,
    reason = 'cancelled_after_capture',
  ): Promise<void> {
    await refundCancelledSpareOrder(this.prisma, this.gateway, { orderId, gatewayPaymentId, amount, reason });
  }

  async releasePayment(
    dto: ReleasePaymentDto,
    actor: AuthUserPayload,
  ) {
    // Authorization: only admin or system can release escrow funds
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException('Only administrators can release escrow funds');
    }

    const booking = await this.prisma.booking.findUnique({
      where: { id: dto.bookingId },
      include: {
        payments: { orderBy: { createdAt: 'desc' } },
        provider: true,
        customer: true,
      },
    });

    if (!booking) {
      throw new NotFoundException(`Booking ${dto.bookingId} not found`);
    }

    const payment = booking.payments?.[0];
    if (!payment) {
      throw new NotFoundException(`Payment record for booking ${dto.bookingId} not found`);
    }

    if (booking.status !== 'COMPLETED') {
      throw new ConflictException(
        'Payment can only be released after the booking is completed',
      );
    }

    // State machine check: must be CAPTURED to release. RELEASED itself is an
    // idempotent success (handled below), REFUNDED is caught by the machine.
    validatePaymentTransition(payment.status, 'RELEASED', actor.role);

    // Idempotency: if already released, return the existing record
    if (payment.status === 'RELEASED' && payment.payoutReference) {
      return {
        status: 'ALREADY_RELEASED',
        payment,
      };
    }

    // P0: a refund issued on the gateway (including a partial refund from the
    // Razorpay dashboard) is not visible in `payment.amount`. Releasing the full
    // captured amount would pay the provider money we no longer hold.
    const refunds = await this.prisma.refund.aggregate({
      where: {
        paymentId: payment.id,
        status: { in: ['PENDING', 'PROCESSED'] },
      },
      _sum: { amount: true },
    });
    const refunded = Number(refunds._sum.amount ?? 0);
    if (refunded > 0) {
      const capturable = Number(payment.amount);
      const releasable = Math.max(0, capturable - refunded);
      this.logger.warn(
        `Refusing release of payment ${payment.id}: ₹${refunded} of ₹${capturable} was refunded`,
      );
      throw new ConflictException(
        `This payment has ₹${refunded} refunded; only ₹${releasable} may be released. ` +
          'Release the remaining net amount through the gateway/manual payout and record that reference, or cancel the refund first.',
      );
    }

    // M10: one bank transfer can't settle two jobs.
    const reused = await this.prisma.payment.findFirst({
      where: { payoutReference: dto.payoutReference, NOT: { id: payment.id } },
      select: { id: true },
    });
    if (reused) {
      throw new ConflictException('This payout reference is already recorded for another payment');
    }

    const updatedPayment = await this.prisma.$transaction(async (tx) => {
      // H3: conditional claim — only a CAPTURED payment can transition to
      // RELEASED, enforced by the WHERE precondition so a concurrent release
      // (double-click/admin retry) cannot apply twice.
      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, status: 'CAPTURED' },
        data: {
          status: 'RELEASED',
          payoutReference: dto.payoutReference,
          paidToProviderAt: new Date(),
        },
      });

      if (claimed.count === 0) {
        throw new ConflictException(
          'Payment release raced with another transition (no longer CAPTURED)',
        );
      }

      const updated = await tx.payment.findUniqueOrThrow({
        where: { id: payment.id },
      });

      // Audit log
      await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          actorRole: actor.role,
          action: 'payment.release',
          entityType: 'Payment',
          entityId: payment.id,
          newValues: {
            status: 'RELEASED',
            payoutReference: dto.payoutReference,
            paidToProviderAt: new Date().toISOString(),
          },
        },
      });

      return updated;
    });

    // Notify provider of payout
    try {
      if (booking.provider?.userId) {
        this.notifications
          .sendPushNotification({
            userId: booking.provider.userId,
            title: 'Payment released',
            body: `₹${Number(updatedPayment.amount).toLocaleString('en-IN')} for a completed job has been released to your account.`,
            data: {
              type: 'PAYMENT_RELEASED',
              bookingId: booking.id,
              paymentId: updatedPayment.id,
              payoutReference: dto.payoutReference,
            },
          })
          .catch(() => {});
      }
    } catch {
      // Non-blocking notification dispatch
    }

    return {
      status: 'RELEASED',
      payment: updatedPayment,
    };
  }
}
