import { HIDDEN_POSITION, isLocationLive, redactForSuspendedProvider, serializeBooking } from './booking-serializer';
import { bookingUpdateMessage } from './booking-messages';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { assertProviderNotSuspended, isProviderSuspended } from '../../common/guards/verified-provider.guard';
import { env } from '../../config/env.config';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { assertPaymentSatisfied, validateBookingTransition, validateServiceRequestTransition } from '../../common/state-machines/state-machines';
import { NotificationsService } from '../notifications/notifications.service';
import { PaymentsService } from '../payments/payments.service';
import { haversineDistanceKm } from '@weyro/api-contracts';
import {
  buildCursorWhere,
  decodeCursor,
  nextPageCursor,
} from '../../common/utils/cursor';

/**
 * Bookings: reading them, moving them through their status machine (with the
 * payment rules and refunds), live tracking and reviews. Split out of
 * QuotationsService; behaviour and routes are unchanged.
 */
const ADMIN_LIST_INCLUDE = {
  customer: true,
  provider: true,
  quotation: { include: { request: { include: { vehicle: true, media: true } } } },
  payments: true,
  review: true,
} satisfies Prisma.BookingInclude;

/**
 * The bookings list for customers and providers loads exactly the fields serializeBooking keeps
 * (toPublicCustomer, toPublicProvider, toPaymentSummary and the six vehicle fields), so the
 * response is unchanged but no full provider/customer/payment rows are read and thrown away.
 * Widen these together with the serializers.
 */
const PUBLIC_LIST_INCLUDE = {
  customer: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } },
  provider: {
    select: {
      id: true,
      businessName: true,
      providerType: true,
      description: true,
      serviceRadiusKm: true,
      verificationStatus: true,
      avgRating: true,
      totalReviews: true,
      completedJobs: true,
      isAvailable: true,
    },
  },
  quotation: {
    include: {
      request: {
        include: {
          vehicle: {
            select: { make: true, model: true, year: true, fuelType: true, transmission: true, color: true },
          },
          media: true,
        },
      },
    },
  },
  payments: {
    select: {
      id: true,
      status: true,
      amount: true,
      currency: true,
      method: true,
      paidAt: true,
      paidToProviderAt: true,
    },
  },
  review: true,
} satisfies Prisma.BookingInclude;

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    // Optional so the many unit suites that build this service by hand keep
    // working; in the real app it is always provided (PaymentsModule).
    @Optional() private readonly payments?: PaymentsService,
  ) {}

  async getBooking(id: string, user: AuthUserPayload) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        customer: true,
        provider: true,
        quotation: {
          include: { request: { include: { vehicle: true, media: true } } },
        },
        payments: true,
        review: true,
      },
    });

    if (!booking || booking.deletedAt) {
      throw new NotFoundException(`Booking with ID ${id} not found`);
    }

    const isCustomerOwner =
      user.customerProfileId && booking.customerId === user.customerProfileId;
    const isProviderOwner =
      user.providerProfileId && booking.providerId === user.providerProfileId;

    if (!isCustomerOwner && !isProviderOwner && user.role !== 'ADMIN') {
      throw new ForbiddenException(
        'You do not have permission to view this booking',
      );
    }

    const serialized = serializeBooking(booking, user.role);
    if (isProviderOwner && !isCustomerOwner && (await isProviderSuspended(this.prisma, user.providerProfileId))) {
      return redactForSuspendedProvider(serialized);
    }
    // The one place a customer sees a business's address: they booked it and have to go there.
    // Not to a suspended business that can't start the job, nor one whose account is gone.
    const { provider } = booking;
    const open = !provider.deletedAt && !(provider.verificationStatus === 'SUSPENDED' && booking.status === 'CONFIRMED');
    if (isCustomerOwner && booking.quotation?.deliveryMethod === 'PICKUP' && booking.status !== 'CANCELLED' && open) {
      return { ...serialized, dropOffAddress: provider.address };
    }
    return serialized;
  }

  async getBookings(
    user: AuthUserPayload,
    cursor?: string,
    limit: number = 20,
    status?: string,
    active?: boolean,
  ) {
    const where: any = { deletedAt: null };
    if (status) {
      where.status = status;
    }
    if (active) {
      // The to-do list: every job still moving, however many finished jobs
      // are newer (the default page of 20 used to push them out).
      where.status = { in: ['CONFIRMED', 'PROVIDER_EN_ROUTE', 'IN_PROGRESS'] };
    }

    if (user.role === 'ADMIN') {
      // Admin sees all
    } else if (user.customerProfileId && user.role === 'CUSTOMER') {
      where.customerId = user.customerProfileId;
    } else if (user.providerProfileId && user.role === 'PROVIDER') {
      where.providerId = user.providerProfileId;
    } else if (user.role === 'BOTH') {
      where.OR = [
        user.customerProfileId ? { customerId: user.customerProfileId } : undefined,
        user.providerProfileId ? { providerId: user.providerProfileId } : undefined,
      ].filter(Boolean);
    } else {
      where.id = 'none';
    }

    const boundedLimit = Math.min(50, Math.max(1, limit));
    const cursorTuple = cursor ? decodeCursor(cursor) : null;

    const items = await this.prisma.booking.findMany({
      where: {
        ...buildCursorWhere(cursorTuple),
        ...where,
      },
      take: boundedLimit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      // Admin gets the raw rows; everyone else only what serializeBooking sends them.
      include: user.role === 'ADMIN' ? ADMIN_LIST_INCLUDE : PUBLIC_LIST_INCLUDE,
    });

    const suspended = await isProviderSuspended(this.prisma, user.providerProfileId);
    return {
      items: items.map((item) => {
        const serialized = serializeBooking(item, user.role);
        // A BOTH account's own customer-side bookings stay fully visible.
        return suspended && item.providerId === user.providerProfileId && item.customerId !== user.customerProfileId
          ? redactForSuspendedProvider(serialized)
          : serialized;
      }),
      nextCursor: nextPageCursor(items, boundedLimit),
    };
  }

  async updateStatus(
    id: string,
    user: AuthUserPayload,
    newStatus: string,
    metadata?: {
      trackingNumber?: string;
      carrierName?: string;
      completionNotes?: string;
      overrideReason?: string;
    },
  ) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        payments: { orderBy: { createdAt: 'desc' } },
        quotation: {
          include: { request: true },
        },
      },
    });

    if (!booking || booking.deletedAt) {
      throw new NotFoundException(`Booking with ID ${id} not found`);
    }

    const isCustomerOwner =
      user.customerProfileId && booking.customerId === user.customerProfileId;
    const isProviderOwner =
      user.providerProfileId && booking.providerId === user.providerProfileId;
    const isAdmin = user.role === 'ADMIN';

    if (!isCustomerOwner && !isProviderOwner && !isAdmin) {
      throw new ForbiddenException('You do not have permission to update this booking');
    }

    // A BOTH account can own this booking on either side. The acting side must
    // come from the ownership relation, not from the account's global role.
    const actorRole: 'ADMIN' | 'PROVIDER' | 'CUSTOMER' = isAdmin
      ? 'ADMIN'
      : isProviderOwner
        ? 'PROVIDER'
        : 'CUSTOMER';

    validateBookingTransition(booking.status, newStatus as any, actorRole);
    if (actorRole === 'PROVIDER' && newStatus !== 'CANCELLED') {
      await assertProviderNotSuspended(this.prisma, booking.providerId);
    }

    // M3: a booking cannot complete (or, if the policy is switched, start)
    // without a CAPTURED payment. Admins may override with an audited reason.
    const latestPayment = booking.payments?.[0];

    // P0: money already paid out cannot be clawed back automatically. Refuse the
    // cancellation instead of recording one that silently keeps the customer's
    // money with the provider, and leave an audit trail for the payout reversal.
    if (newStatus === 'CANCELLED' && latestPayment?.status === 'RELEASED') {
      await this.prisma.auditLog.create({
        data: {
          actorId: user.sub,
          actorRole: user.role,
          action: 'payment.clawback_required',
          entityType: 'Payment',
          entityId: latestPayment.id,
          newValues: {
            bookingId: booking.id,
            amount: Number(latestPayment.amount),
            payoutReference: latestPayment.payoutReference ?? null,
            reason: 'cancel_after_release',
          },
        },
      });
      throw new ConflictException(
        'This payment was already released to the provider. Reverse the payout first, then cancel the booking. The attempt has been logged.',
      );
    }
    const paymentGate = assertPaymentSatisfied({
      targetStatus: newStatus as any,
      paymentStatus: latestPayment?.status as any,
      actorRole,
      overrideReason: metadata?.overrideReason,
    });

    const data: any = { status: newStatus as any };
    if (metadata?.trackingNumber !== undefined) {
      data.trackingNumber = metadata.trackingNumber;
    }
    if (metadata?.carrierName !== undefined) {
      data.carrierName = metadata.carrierName;
    }
    if (metadata?.completionNotes !== undefined) {
      data.completionNotes = metadata.completionNotes;
    }
    if (newStatus === 'IN_PROGRESS') {
      data.etaMinutes = null; // it was the time to the customer, not to a tow's drop-off
    }
    if (newStatus === 'IN_PROGRESS' && !booking.startedAt) {
      data.startedAt = new Date();
    }
    if (newStatus === 'COMPLETED' && !booking.completedAt) {
      data.completedAt = new Date();
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      // M2: compare-and-set. The row is only written if it is still in the
      // status we validated the transition against; a concurrent update (e.g.
      // the customer cancelling while the provider completes) makes this match
      // zero rows instead of silently overwriting it.
      const claimed = await tx.booking.updateMany({
        where: { id, status: booking.status },
        data,
      });
      if (claimed.count === 0) {
        throw new ConflictException('Booking changed, refresh and try again');
      }
      const updatedBooking = await tx.booking.findUniqueOrThrow({
        where: { id },
        include: {
          customer: true,
          provider: true,
          quotation: true,
          payments: { orderBy: { createdAt: 'desc' } },
        },
      });

      // Audit #29: every admin decision on a job is in /admin/activity-logs, not only payment overrides.
      if (paymentGate.overridden || actorRole === 'ADMIN') {
        await tx.auditLog.create({
          data: {
            actorId: user.sub,
            actorRole: user.role,
            action: paymentGate.overridden ? 'booking.payment_override' : 'booking.admin_status',
            entityType: 'Booking',
            entityId: id,
            oldValues: { status: booking.status, paymentStatus: latestPayment?.status ?? null },
            newValues: { status: newStatus, reason: paymentGate.reason ?? metadata?.overrideReason ?? null },
          },
        });
      }

      // Starting and completing a job must move the request through its own
      // state machine (ACCEPTED -> IN_PROGRESS -> COMPLETED).
      if (newStatus === 'IN_PROGRESS' && booking.quotation?.request) {
        const request = booking.quotation.request;
        if (request.status === 'ACCEPTED') {
          validateServiceRequestTransition('ACCEPTED', 'IN_PROGRESS', actorRole);
          await this.moveRequest(tx, request.id, 'ACCEPTED', 'IN_PROGRESS');
        }
      }

      // If work is completed, transition ServiceRequest to COMPLETED as well
      if (newStatus === 'COMPLETED' && booking.quotation?.request) {
        const request = booking.quotation.request;
        if (request.status === 'ACCEPTED') {
          validateServiceRequestTransition('ACCEPTED', 'IN_PROGRESS', actorRole);
          await this.moveRequest(tx, request.id, 'ACCEPTED', 'IN_PROGRESS');
        }
        const fromStatus = request.status === 'ACCEPTED' ? 'IN_PROGRESS' : request.status;
        validateServiceRequestTransition(fromStatus, 'COMPLETED', actorRole);
        await this.moveRequest(tx, request.id, fromStatus, 'COMPLETED');

      }

      // A cancelled booking cancels its request too; otherwise it stays "Accepted" forever and the
      // customer can't move on (the other quotes were rejected on accept).
      if (newStatus === 'CANCELLED' && booking.quotation?.request) {
        const request = booking.quotation.request;
        if (request.status === 'ACCEPTED' || request.status === 'IN_PROGRESS') {
          validateServiceRequestTransition(request.status, 'CANCELLED', 'SYSTEM');
          await this.moveRequest(tx, request.id, request.status, 'CANCELLED');
        }
      }
      // Public "jobs completed" count on provider profiles. completedAt is only
      // unset on the first completion, so DISPUTED -> COMPLETED doesn't recount.
      // shortcut: a completed job later cancelled via DISPUTED stays counted; decrement there if admins start doing that.
      if (newStatus === 'COMPLETED' && !booking.completedAt) {
        await tx.providerProfile.update({
          where: { id: booking.providerId },
          data: { completedJobs: { increment: 1 } },
        });
      }

      return updatedBooking;
    });

    // M3: cancelling after the customer paid refunds them through the gateway.
    // Never fails the cancellation: a refund problem is logged and audited by
    // PaymentsService and leaves the payment CAPTURED for manual follow-up.
    // Manual refunds: it stays CAPTURED and waits on the admin's list (PaymentsService.refundsWaiting).
    if (env.REFUNDS_AUTOMATIC && newStatus === 'CANCELLED' && latestPayment?.status === 'CAPTURED' && this.payments) {
      try {
        await this.payments.refundCapturedBookingPayment(latestPayment.id, {
          reason: 'booking_cancelled',
          actorId: user.sub,
          actorRole: user.role,
        });
        (updated as any).payments = await this.prisma.payment.findMany({
          where: { bookingId: id },
          orderBy: { createdAt: 'desc' },
        });
      } catch (error) {
        this.logger.error(
          `Refund after cancelling booking ${id} threw: ${(error as Error).message}`,
        );
      }
    }

    // Notify the other party in plain words (the customer when the provider
    // moves the job, the provider when the customer cancels or disputes).
    // Re-sending the current status (to add notes, or retry a refund) notifies nobody (audit #31).
    if (newStatus !== booking.status) try {
      const [customer, provider] = await Promise.all([
        this.prisma.customerProfile.findUnique({ where: { id: booking.customerId }, select: { userId: true } }),
        this.prisma.providerProfile.findUnique({
          where: { id: booking.providerId },
          select: { userId: true, businessName: true },
        }),
      ]);
      const targets: { userId: string; audience: 'customer' | 'provider' }[] = [];
      if (!isCustomerOwner && customer?.userId) targets.push({ userId: customer.userId, audience: 'customer' });
      if (!isProviderOwner && provider?.userId) targets.push({ userId: provider.userId, audience: 'provider' });

      for (const target of targets) {
        const message = bookingUpdateMessage({
          status: newStatus,
          jobTitle: booking.quotation?.request?.title ?? 'your job',
          providerName: provider?.businessName ?? 'Your provider',
          category: booking.quotation?.request?.category,
          audience: target.audience,
          ref: booking.ref,
        });
        this.notifications
          .sendPushNotification({
            userId: target.userId,
            ...message,
            data: {
              type: 'BOOKING_STATUS_CHANGED',
              bookingId: booking.id,
              status: newStatus,
              audience: target.audience,
            },
          })
          .catch(() => {});
      }
    } catch {
      // Non-blocking notification dispatch
    }

    // Same view rules as GET /bookings/:id: a suspended business (it may still cancel) sees no
    // customer details in the answer either.
    const serialized = serializeBooking(updated, user.role);
    if (isProviderOwner && !isCustomerOwner && (await isProviderSuspended(this.prisma, user.providerProfileId))) {
      return redactForSuspendedProvider(serialized);
    }
    return serialized;
  }

  /** M2: compare-and-set a service request's status inside a transaction. */
  private async moveRequest(
    tx: Prisma.TransactionClient,
    requestId: string,
    from: string,
    to: string,
  ): Promise<void> {
    const moved = await tx.serviceRequest.updateMany({
      where: { id: requestId, status: from as never },
      data: { status: to as never },
    });
    if (moved.count === 0) {
      throw new ConflictException('Request changed, refresh and try again');
    }
  }

  async updateLocation(
    bookingId: string,
    user: AuthUserPayload,
    input: { latitude: number; longitude: number; etaMinutes?: number },
  ) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { quotation: { include: { request: true } } },
    });

    if (!booking) {
      throw new NotFoundException(`Booking with ID ${bookingId} not found`);
    }

    const isProviderOwner =
      user.providerProfileId && booking.providerId === user.providerProfileId;
    const isAdmin = user.role === 'ADMIN';

    if (!isProviderOwner && !isAdmin) {
      throw new ForbiddenException(
        'Only the assigned provider can share location for this booking',
      );
    }
    // H2: a suspended business can't keep tracking towards the customer.
    if (isProviderOwner && !isAdmin) {
      await assertProviderNotSuspended(this.prisma, booking.providerId);
    }

    const request = booking.quotation?.request;
    if (!isLocationLive(booking.status, request?.category)) {
      throw new BadRequestException('Location is shared only on the way to the customer or while towing');
    }

    let etaMinutes = input.etaMinutes;
    if (etaMinutes === undefined && request) {
      const isTowing = request.category === 'TOWING';
      const headingToDropoff =
        isTowing && booking.status === 'IN_PROGRESS';
      const destination =
        headingToDropoff &&
        typeof request.dropoffLatitude === 'number' &&
        typeof request.dropoffLongitude === 'number'
          ? {
              latitude: request.dropoffLatitude,
              longitude: request.dropoffLongitude,
            }
          : { latitude: request.latitude, longitude: request.longitude };

      // Assume 30 km/h average city speed for a conservative ETA.
      const distanceKm = haversineDistanceKm(
        { latitude: input.latitude, longitude: input.longitude },
        destination,
      );
      etaMinutes = Math.max(1, Math.ceil((distanceKm / 30) * 60));
    }

    const updated = await this.prisma.booking.update({
      where: { id: bookingId },
      data: {
        providerLatitude: input.latitude,
        providerLongitude: input.longitude,
        providerLocationUpdatedAt: new Date(),
        etaMinutes: etaMinutes ?? booking.etaMinutes,
      },
      select: {
        id: true,
        status: true,
        providerLatitude: true,
        providerLongitude: true,
        providerLocationUpdatedAt: true,
        etaMinutes: true,
      },
    });

    return updated;
  }

  async getTracking(bookingId: string, user: AuthUserPayload) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        status: true,
        customerId: true,
        providerId: true,
        providerLatitude: true,
        providerLongitude: true,
        providerLocationUpdatedAt: true,
        etaMinutes: true,
        quotation: { select: { request: { select: { category: true } } } },
      },
    });

    if (!booking) {
      throw new NotFoundException(`Booking with ID ${bookingId} not found`);
    }

    const canAccess =
      user.role === 'ADMIN' ||
      (user.customerProfileId && user.customerProfileId === booking.customerId) ||
      (user.providerProfileId && user.providerProfileId === booking.providerId);

    if (!canAccess) {
      throw new ForbiddenException('You do not have access to this booking');
    }

    return {
      bookingId: booking.id,
      status: booking.status,
      providerLatitude: booking.providerLatitude,
      providerLongitude: booking.providerLongitude,
      providerLocationUpdatedAt: booking.providerLocationUpdatedAt,
      etaMinutes: booking.etaMinutes,
      ...(user.role === 'ADMIN' || isLocationLive(booking.status, booking.quotation?.request?.category) ? {} : HIDDEN_POSITION),
    };
  }

  async addReview(
    bookingId: string,
    user: AuthUserPayload,
    rating: number,
    comment?: string,
  ) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { provider: { select: { userId: true } } },
    });

    if (!booking || booking.deletedAt) {
      throw new NotFoundException(`Booking with ID ${bookingId} not found`);
    }

    if (
      user.role !== 'ADMIN' &&
      (!user.customerProfileId || booking.customerId !== user.customerProfileId)
    ) {
      throw new ForbiddenException('Only the booking customer can leave a review');
    }

    // Same principal on both sides (a BOTH account): a self-review would inflate
    // the provider's public rating and completed-job count.
    if (booking.provider?.userId && booking.provider.userId === user.sub) {
      throw new ForbiddenException('You cannot review your own work');
    }

    if (booking.status !== 'COMPLETED' && user.role !== 'ADMIN') {
      throw new BadRequestException('Reviews can only be submitted for completed bookings');
    }

    return await this.prisma.$transaction(async (tx) => {
      const review = await tx.review.create({
        data: {
          bookingId,
          customerId: booking.customerId,
          providerId: booking.providerId,
          rating: Math.max(1, Math.min(5, Math.round(rating))),
          comment,
        },
      });

      // Recompute provider average rating and review count
      const allReviews = await tx.review.findMany({
        where: { providerId: booking.providerId, status: 'ACTIVE' },
        select: { rating: true },
      });

      const totalReviews = allReviews.length;
      const sum = allReviews.reduce((acc, r) => acc + r.rating, 0);
      const avgRating = totalReviews > 0 ? Number((sum / totalReviews).toFixed(1)) : 0;

      await tx.providerProfile.update({
        where: { id: booking.providerId },
        data: {
          avgRating,
          totalReviews,
        },
      });

      return review;
    });
  }
}
