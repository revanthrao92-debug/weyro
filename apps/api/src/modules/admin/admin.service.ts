import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { SessionRevocationService } from '../../common/auth/session-revocation.service';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CacheService } from '../../common/redis/cache.service';
import { PrismaService } from '../../prisma/prisma.service';
import { VerifyProviderDto } from './dto/verify-provider.dto';
import { recordDetail } from './record-detail';
import {
  AdminOverviewMetrics,
  EscrowLedgerEntry,
  jobTypeById,
  parseRef,
  PROVIDER_TYPE_CATEGORIES,
  ProviderVerificationRecord,
} from '@weyro/api-contracts';
import type { GaragePriceInput } from '@weyro/validation';
import { clearPriceGuideCache } from '../damage-requests/price-guide';
import {
  buildCursorWhere,
  decodeCursor,
  nextPageCursor,
} from '../../common/utils/cursor';
import {
  STORAGE_SERVICE,
  StorageService,
} from '../uploads/interfaces/storage.interface';
import { PaymentsService } from '../payments/payments.service';


/** Fingerprint of a business's KYC documents (labels and keys) and status, for approve-what-you-reviewed. */
export function documentsVersion(documents: unknown, status: string): string {
  const entries = documents && typeof documents === 'object' && !Array.isArray(documents)
    ? Object.entries(documents as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
    : [];
  return crypto.createHash('sha256').update(JSON.stringify([status, entries])).digest('hex').slice(0, 16);
}

/** What the business is told about a decision. The admin's note is private and never part of it. */
function decisionAlert(from: string, to: string) {
  if (to === 'VERIFIED') {
    const text =
      from === 'SUSPENDED'
        ? { title: 'Your account is active again', body: 'You can take work on Weyro again.' }
        : { title: 'Your business is approved', body: 'You can now take work on Weyro.' };
    return { type: 'provider.approved', dataType: 'PROVIDER_APPROVED', ...text };
  }
  if (to === 'REJECTED') {
    return {
      type: 'provider.rejected',
      dataType: 'PROVIDER_REJECTED',
      title: 'Your documents were not approved',
      body: 'Open Weyro to send new documents on WhatsApp.',
    };
  }
  return null; // suspending says nothing to the business itself
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    @Optional()
    @Inject(STORAGE_SERVICE)
    private readonly storage?: StorageService,
    @Optional()
    private readonly revocation?: SessionRevocationService,
    @Optional()
    private readonly cache?: CacheService,
  ) {}

  async getOverview(): Promise<AdminOverviewMetrics> {
    const live = { deletedAt: null };
    const [
      totalRequests,
      openBroadcasts,
      totalQuotations,
      acceptedQuotations,
      totalBookings,
      completedBookings,
      pendingVerifications,
      verifiedProviders,
      jobPayments,
      partsPaid,
      tripsDone,
    ] = await Promise.all([
      this.prisma.serviceRequest.count({ where: live }),
      this.prisma.serviceRequest.count({ where: { ...live, status: 'OPEN', isBroadcast: true } }),
      this.prisma.quotation.count({ where: live }),
      this.prisma.quotation.count({ where: { ...live, status: 'ACCEPTED' } }),
      this.prisma.booking.count({ where: live }),
      this.prisma.booking.count({ where: { ...live, status: 'COMPLETED' } }),
      this.prisma.providerProfile.count({ where: { ...live, verificationStatus: 'PENDING' } }),
      this.prisma.providerProfile.count({ where: { ...live, verificationStatus: 'VERIFIED' } }),
      // Collected money only: AUTHORIZED is just a hold, REFUND_PENDING is on
      // its way out. RELEASED is still money we collected (it simply moved to
      // the provider), so excluding it made the total drop to ₹0 after a payout.
      this.prisma.payment.aggregate({
        // Money held for a cancelled job goes back to the customer, so it isn't money in either.
        where: { ...live, OR: [{ status: 'RELEASED' }, { status: 'CAPTURED', booking: { status: { not: 'CANCELLED' } } }] },
        _sum: { amount: true },
      }),
      this.prisma.sparePartOrder.aggregate({
        where: { ...live, paidAt: { not: null }, refundedAt: null },
        _sum: { totalAmount: true },
      }),
      // Driver Go is settled directly with the driver (no payment row exists),
      // so the recorded Driver Go total is gross trip value, not collected
      // money. It is surfaced as its own line and must not be read as revenue.
      this.prisma.driverBooking.aggregate({
        where: { ...live, status: 'COMPLETED' },
        _sum: { totalAmount: true },
      }),
    ]);

    const jobs = Number(jobPayments._sum.amount ?? 0);
    const parts = Number(partsPaid._sum.totalAmount ?? 0);
    const trips = Number(tripsDone._sum.totalAmount ?? 0);

    return {
      totalRequests,
      openBroadcasts,
      totalQuotations,
      acceptedQuotations,
      totalBookings,
      completedBookings,
      totalEscrowVolume: jobs,
      moneyIn: { total: jobs + parts + trips, jobs, parts, trips },
      pendingVerifications,
      verifiedProviders,
    };
  }

  async getOrders(params: { status?: string; fulfillmentStatus?: string }) {
    const items = await this.prisma.sparePartOrder.findMany({
      where: {
        deletedAt: null,
        ...(params.status ? { status: params.status as any } : {}),
        ...(params.fulfillmentStatus
          ? { fulfillmentStatus: params.fulfillmentStatus as any }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        ref: true,
        id: true,
        status: true,
        fulfillmentStatus: true,
        quantity: true,
        totalAmount: true,
        currency: true,
        createdAt: true,
        paidAt: true,
        refundedAt: true,
        carrierName: true,
        trackingNumber: true,
        sparePart: { select: { name: true, partNumber: true } },
        provider: { select: { businessName: true, providerType: true } },
        customer: { select: { firstName: true, lastName: true } },
      },
    });

    return {
      items: items.map((item) => ({
        ...item,
        totalAmount: Number(item.totalAmount),
      })),
    };
  }

  async getBookings(params: { status?: string; category?: string }) {
    const items = await this.prisma.booking.findMany({
      where: {
        deletedAt: null,
        ...(params.status ? { status: params.status as any } : {}),
        ...(params.category
          ? { quotation: { request: { category: params.category as any } } }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        customer: { select: { firstName: true, lastName: true } },
        provider: { select: { businessName: true, providerType: true } },
        quotation: {
          include: {
            request: {
              select: {
                id: true,
                title: true,
                category: true,
                address: true,
              },
            },
          },
        },
        payments: { orderBy: { createdAt: 'desc' } },
      },
    });

    return {
      items: items.map((booking) => ({
        id: booking.id,
        ref: booking.ref,
        status: booking.status,
        scheduledAt: booking.scheduledAt,
        createdAt: booking.createdAt,
        completedAt: booking.completedAt,
        completionNotes: booking.completionNotes,
        customer: booking.customer,
        provider: booking.provider,
        request: booking.quotation?.request ?? null,
        totalCost: Number(booking.quotation?.totalCost ?? 0),
        payment: booking.payments[0]
          ? {
              id: booking.payments[0].id,
              status: booking.payments[0].status,
              amount: Number(booking.payments[0].amount),
            }
          : null,
      })),
    };
  }

  refundsWaiting() {
    return this.payments.refundsWaiting();
  }

  /**
   * Admin refund of a booking payment. Uses the same refund path as cancellations
   * (PaymentsService.refundCapturedBookingPayment): REFUND_PENDING + a Refund row, confirmed by the
   * gateway webhook. A refund already in progress is never started twice.
   */
  async refundBooking(bookingId: string, adminUserId?: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { payments: { orderBy: { createdAt: 'desc' } }, customer: { select: { userId: true } } },
    });
    if (!booking || booking.deletedAt) {
      throw new NotFoundException(`Booking with ID ${bookingId} not found`);
    }
    const payment = booking.payments[0];
    if (!payment) {
      throw new ConflictException('Booking has no payment to refund');
    }
    if (payment.status === 'REFUNDED' || payment.status === 'REFUND_PENDING') {
      return { bookingId, paymentId: payment.id, status: payment.status, refundId: null };
    }
    if (payment.status !== 'CAPTURED') {
      throw new ConflictException(
        `Only a captured payment can be refunded (this one is ${payment.status.toLowerCase()})`,
      );
    }

    const result = await this.payments.refundCapturedBookingPayment(payment.id, {
      reason: 'admin_refund',
      actorId: adminUserId,
      actorRole: 'ADMIN',
    });
    if (result.status === 'SKIPPED') {
      throw new ConflictException('Payment is no longer refundable');
    }
    if (result.status === 'FAILED') {
      throw new ConflictException('Razorpay refused the refund; the payment is unchanged. Try again or check Razorpay.');
    }
    // The customer was promised this refund and may have waited for it. The money has moved, so a
    // failed alert is only logged.
    await this.prisma.outboxEvent
      .create({
        data: {
          type: 'payment.refund_sent',
          payload: {
            userId: booking.customer.userId,
            title: 'Refund sent',
            body: `Your refund for job ${booking.ref} is on its way. Banks usually take 5 to 7 working days.`,
            data: { type: 'BOOKING_REFUNDED', audience: 'customer', bookingId },
          },
        },
      })
      .catch((error: Error) => this.logger.error(`Refund alert for booking ${bookingId} failed: ${error.message}`));
    return { bookingId, paymentId: payment.id, status: result.status, refundId: result.refundId ?? null };
  }

  async getProviders(status?: string): Promise<ProviderVerificationRecord[]> {
    const providers = await this.prisma.providerProfile.findMany({
      // Deleted businesses leave the review queue (their detail page still opens for history).
      where: { deletedAt: null, ...(status ? { verificationStatus: status as any } : {}) },
      orderBy: { createdAt: 'desc' },
    });

    return providers.map((p) => ({
      id: p.id,
      businessName: p.businessName,
      providerType: p.providerType as any,
      phone: p.phone,
      address: p.address,
      verificationStatus: p.verificationStatus as any,
      createdAt: p.createdAt.toISOString(),
    }));
  }

  async verifyProvider(
    id: string,
    dto: VerifyProviderDto,
    adminUserId?: string,
  ): Promise<ProviderVerificationRecord> {
    const provider = await this.prisma.providerProfile.findFirst({
      where: { id, deletedAt: null },
    });

    if (!provider) {
      throw new NotFoundException(`Provider with ID ${id} not found`);
    }
    // Lifecycle #4 (Stripe's pattern: a review is tied to the exact files): approving needs the
    // fingerprint of the documents and status the admin saw, and the write only lands if both are
    // unchanged. So an old screen can't approve a business another admin just suspended.
    const reviewed = documentsVersion(provider.verificationDocuments, provider.verificationStatus);
    if (dto.status === 'VERIFIED' && dto.documentsVersion !== reviewed) {
      throw new ConflictException('This business changed since you opened it. Open it again and review it.');
    }
    // Only an approval is tied to the documents: a suspend or reject must land even if the business
    // is re-uploading at that moment. Only an approval lifts a suspension: any other change would undo
    // it by mistake.
    // The decision and its audit row commit together (audit 23 Dec #12): no decision without a record.
    const { updated, oldStatus } = await this.prisma.$transaction(async (tx) => {
      // Locked, so two admins deciding at once go one after the other: one alert, and a true old status.
      const [locked] = await tx.$queryRaw<{ verificationStatus: string }[]>`
        SELECT "verificationStatus" FROM "provider_profiles" WHERE "id" = ${id} FOR UPDATE`;
      const oldStatus = locked?.verificationStatus ?? provider.verificationStatus;
      const { count } = await tx.providerProfile.updateMany({
        where:
          dto.status === 'VERIFIED'
            ? { id, verificationStatus: provider.verificationStatus, verificationDocuments: { equals: provider.verificationDocuments ?? Prisma.DbNull } }
            : dto.status === 'SUSPENDED'
              ? { id }
              : { id, verificationStatus: { not: 'SUSPENDED' } },
        data: {
          verificationStatus: dto.status as any,
          verifiedBy: adminUserId,
          verifiedAt: dto.status === 'VERIFIED' ? new Date() : null,
          auditorNotes: dto.auditorNotes,
        },
      });
      if (count !== 1) {
        throw new ConflictException('This business changed since you opened it. Open it again and review it.');
      }
      const row = await tx.providerProfile.findUniqueOrThrow({ where: { id } });
      await tx.auditLog.create({
        data: {
          actorId: adminUserId ?? null,
          actorRole: 'ADMIN',
          action: 'provider.verify',
          entityType: 'ProviderProfile',
          entityId: id,
          oldValues: { status: oldStatus },
          newValues: {
            status: row.verificationStatus,
            auditorNotes: dto.auditorNotes ?? null,
          },
        },
      });
      const alert = row.verificationStatus === oldStatus ? null : decisionAlert(oldStatus, row.verificationStatus);
      if (alert) {
        await tx.outboxEvent.create({
          data: {
            type: alert.type,
            payload: {
              userId: provider.userId,
              title: alert.title,
              body: alert.body,
              data: { type: alert.dataType, audience: 'provider', route: '/verification' },
            },
          },
        });
      }
      return { updated: row, oldStatus };
    });

    // Customers must see the new status (badge, suspension) now, not after the 5-minute cache.
    await this.cache?.del(`provider:public:${id}`);

    // M10: suspension must take effect NOW, not when the access token expires.
    if (dto.status === 'SUSPENDED' && oldStatus !== 'SUSPENDED') {
      await this.revocation?.revokeUser(provider.userId);
      await this.notifyCustomersOfSuspension(provider.id, provider.businessName);
    }

    return {
      id: updated.id,
      businessName: updated.businessName,
      providerType: updated.providerType as any,
      phone: updated.phone,
      address: updated.address,
      verificationStatus: updated.verificationStatus as any,
      auditorNotes: dto.auditorNotes,
      createdAt: updated.createdAt.toISOString(),
    };
  }

  /**
   * Customers with unfinished work from a business that was just suspended hear it from us, once
   * each, instead of waiting on a business that can no longer act. Delivered through the outbox.
   */
  private async notifyCustomersOfSuspension(providerId: string, businessName: string): Promise<void> {
    const [bookings, trips, orders] = await Promise.all([
      this.prisma.booking.findMany({
        where: { providerId, deletedAt: null, status: { in: ['CONFIRMED', 'PROVIDER_EN_ROUTE', 'IN_PROGRESS'] } },
        select: { customer: { select: { userId: true } } },
      }),
      this.prisma.driverBooking.findMany({
        where: { driverId: providerId, deletedAt: null, status: { in: ['REQUESTED', 'CONFIRMED', 'DRIVER_EN_ROUTE', 'ARRIVED', 'IN_PROGRESS'] } },
        select: { customer: { select: { userId: true } } },
      }),
      this.prisma.sparePartOrder.findMany({
        where: { providerId, deletedAt: null, status: 'PAID', fulfillmentStatus: { not: 'DELIVERED' } },
        select: { customer: { select: { userId: true } } },
      }),
    ]);
    const userIds = [...new Set([...bookings, ...trips, ...orders].map((row) => row.customer.userId))];
    if (userIds.length === 0) return;
    await this.prisma.outboxEvent.createMany({
      data: userIds.map((userId) => ({
        type: 'provider.suspended',
        payload: {
          userId,
          title: `${businessName} is paused on Weyro`,
          body: "They can't continue your booking or order right now. If the work hasn't started you can cancel it for a full refund; otherwise Weyro support will contact you.",
          data: { type: 'PROVIDER_SUSPENDED', providerId, route: '/bookings' },
        },
      })),
    });
  }

  /** Price guide: one garage's usual prices (admin-entered, from the garage itself). */
  async listGaragePrices(providerId: string) {
    const rows = await this.prisma.garagePrice.findMany({
      where: { providerId },
      orderBy: [{ jobType: 'asc' }, { carSize: 'asc' }],
    });
    return rows.map((r) => ({ ...r, lowPrice: Number(r.lowPrice), highPrice: Number(r.highPrice) }));
  }

  /**
   * Add or change a garage's usual price for a job and car size. Only for jobs that kind of business
   * actually does (a towing company can't price a ceramic coating). Audit-logged.
   */
  async saveGaragePrice(providerId: string, dto: GaragePriceInput, adminUserId: string) {
    const provider = await this.prisma.providerProfile.findFirst({
      where: { id: providerId, deletedAt: null },
      select: { id: true, providerType: true },
    });
    if (!provider) throw new NotFoundException(`Provider with ID ${providerId} not found`);
    const job = jobTypeById(dto.jobType);
    const categories: readonly string[] = PROVIDER_TYPE_CATEGORIES[provider.providerType] ?? [];
    if (!job || !categories.includes(job.category)) {
      throw new BadRequestException('This business does not do that kind of job.');
    }
    const data = { lowPrice: dto.lowPrice, highPrice: dto.highPrice, enteredById: adminUserId };
    const where = { providerId_jobType_carSize: { providerId, jobType: dto.jobType, carSize: dto.carSize } };
    // The change and its audit row (with the old range, so it can be traced or restored) land together.
    const saved = await this.prisma.$transaction(async (tx) => {
      const before = await tx.garagePrice.findUnique({ where });
      const row = await tx.garagePrice.upsert({
        where,
        update: data,
        create: { providerId, jobType: dto.jobType, carSize: dto.carSize, ...data },
      });
      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          actorRole: 'ADMIN',
          action: 'garage_price.save',
          entityType: 'ProviderProfile',
          entityId: providerId,
          oldValues: before ? { lowPrice: Number(before.lowPrice), highPrice: Number(before.highPrice) } : undefined,
          newValues: { jobType: dto.jobType, carSize: dto.carSize, lowPrice: dto.lowPrice, highPrice: dto.highPrice },
        },
      });
      return row;
    });
    clearPriceGuideCache(); // this server shows the change at once (others within their 5-min cache)
    return { ...saved, lowPrice: Number(saved.lowPrice), highPrice: Number(saved.highPrice) };
  }

  async deleteGaragePrice(providerId: string, priceId: string, adminUserId: string) {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.garagePrice.findFirst({ where: { id: priceId, providerId } });
      if (!before) throw new NotFoundException('Price not found');
      await tx.garagePrice.delete({ where: { id: priceId } });
      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          actorRole: 'ADMIN',
          action: 'garage_price.delete',
          entityType: 'ProviderProfile',
          entityId: providerId,
          oldValues: {
            jobType: before.jobType,
            carSize: before.carSize,
            lowPrice: Number(before.lowPrice),
            highPrice: Number(before.highPrice),
          },
        },
      });
    });
    clearPriceGuideCache();
    return { deleted: true };
  }

  async getEscrowLedger(): Promise<EscrowLedgerEntry[]> {
    const payments = await this.prisma.payment.findMany({
      where: {
        status: { in: ['PENDING', 'AUTHORIZED', 'CAPTURED', 'REFUND_PENDING', 'REFUNDED', 'RELEASED'] },
      },
      include: {
        booking: {
          include: {
            customer: true,
            provider: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return payments.map((payment) => ({
      bookingId: payment.bookingId,
      paymentId: payment.id,
      paymentRef: payment.ref,
      bookingRef: payment.booking?.ref,
      customerName: `${payment.booking?.customer?.firstName || 'Customer'} ${
        payment.booking?.customer?.lastName || ''
      }`.trim(),
      providerName:
        payment.booking?.provider?.businessName || 'Verified Provider',
      amount: Number(payment.amount),
      status:
        payment.status === 'REFUNDED'
          ? 'REFUNDED_TO_CUSTOMER'
          : payment.status === 'RELEASED'
            ? 'RELEASED_TO_PROVIDER'
            : payment.status === 'REFUND_PENDING'
              ? 'REFUND_IN_PROGRESS' // leaving: requested from Razorpay, not yet confirmed
              : payment.status === 'PENDING' || payment.status === 'AUTHORIZED'
                ? 'AWAITING_PAYMENT' // not collected: a hold is not money
                : payment.booking?.status === 'CANCELLED'
                  ? 'REFUND_WAITING' // held, but owed back: an admin still has to send it
                  : 'HELD_IN_ESCROW',
      bookingStatus: payment.booking?.status,
      payoutReference: payment.payoutReference ?? undefined,
      releasedAt:
        payment.status === 'REFUNDED'
          ? undefined
          : payment.paidToProviderAt?.toISOString() ??
            (payment.status === 'RELEASED'
              ? (payment.booking?.completedAt ?? payment.updatedAt).toISOString()
              : undefined),
      confirmedAt: (payment.paidAt ?? payment.createdAt).toISOString(),
      completedAt: payment.booking?.completedAt
        ? payment.booking.completedAt.toISOString()
        : undefined,
    }));
  }

  async getProviderDetail(id: string, adminUserId: string) {
    const provider = await this.prisma.providerProfile.findUnique({
      where: { id },
      include: {
        user: { select: { email: true, phone: true, isActive: true } },
        _count: {
          select: { quotations: true, bookings: true, reviews: true, spareParts: true },
        },
      },
    });

    if (!provider) {
      throw new NotFoundException(`Provider with ID ${id} not found`);
    }

    const { user, _count, ...profile } = provider;
    const verificationDocuments = await this.resolveDocuments(provider.verificationDocuments);
    // Audit #23: opening someone's ID documents (signed download links) leaves a trail.
    if (verificationDocuments && Object.keys(verificationDocuments).length > 0) {
      await this.prisma.auditLog.create({
        data: {
          actorId: adminUserId,
          actorRole: 'ADMIN',
          action: 'provider.documents.view',
          entityType: 'ProviderProfile',
          entityId: id,
          newValues: { documents: Object.keys(verificationDocuments) },
        },
      });
    }

    return {
      ...profile,
      email: user.email,
      verificationDocuments,
      documentsVersion: documentsVersion(provider.verificationDocuments, provider.verificationStatus),
      counts: {
        quotations: _count.quotations,
        bookings: _count.bookings,
        reviews: _count.reviews,
        listings: _count.spareParts,
      },
    };
  }

  /** Private buckets store keys; admins need a short-lived signed URL. */
  private async resolveDocuments(value: unknown): Promise<Record<string, string> | null> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const entries = Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    );
    const resolved = await Promise.all(
      entries.map(async ([label, key]) => {
        if (/^https?:\/\//i.test(key) || !this.storage) return [label, key] as const;
        try {
          const { downloadUrl } = await this.storage.getPresignedDownloadUrl({
            key,
            expiresInSeconds: 300,
          });
          return [label, downloadUrl] as const;
        } catch {
          return [label, key] as const;
        }
      }),
    );
    return Object.fromEntries(resolved);
  }

  async getActivityLogs(params: { action?: string; cursor?: string; limit?: number }) {
    const boundedLimit = Math.min(100, Math.max(1, params.limit || 20));
    const cursorTuple = params.cursor ? decodeCursor(params.cursor) : null;
    const where: any = {
      ...buildCursorWhere(cursorTuple),
    };

    if (params.action) {
      where.action = params.action;
    }

    const items = await this.prisma.auditLog.findMany({
      where,
      take: boundedLimit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        actorId: true,
        actorRole: true,
        action: true,
        entityType: true,
        entityId: true,
        oldValues: true,
        newValues: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
      },
    });

    // Weyro reference number of each logged record (one query per record type on this page).
    const refs = new Map<string, string>();
    const idsOf = (type: string) => [...new Set(items.filter((l) => l.entityType === type && l.entityId).map((l) => l.entityId!))];
    const lookups: [string, (ids: string[]) => Promise<{ id: string; ref: string }[]>][] = [
      ['Booking', (ids) => this.prisma.booking.findMany({ where: { id: { in: ids } }, select: { id: true, ref: true } })],
      ['Payment', (ids) => this.prisma.payment.findMany({ where: { id: { in: ids } }, select: { id: true, ref: true } })],
      ['ServiceRequest', (ids) => this.prisma.serviceRequest.findMany({ where: { id: { in: ids } }, select: { id: true, ref: true } })],
      ['SparePartOrder', (ids) => this.prisma.sparePartOrder.findMany({ where: { id: { in: ids } }, select: { id: true, ref: true } })],
    ];
    await Promise.all(
      lookups.map(async ([type, find]) => {
        const ids = idsOf(type);
        if (ids.length) for (const row of await find(ids)) refs.set(row.id, row.ref);
      }),
    );

    return {
      items: items.map((log) => ({
        ...log,
        entityRef: log.entityId ? (refs.get(log.entityId) ?? null) : null,
        newValues: log.newValues ?? undefined,
        oldValues: log.oldValues ?? undefined,
        createdAt: log.createdAt.toISOString(),
      })),
      nextCursor: nextPageCursor(items, boundedLimit),
    };
  }

  /**
   * Traffic snapshot: per-day volumes of the last 7 days for each service
   * surface, plus selected totals. Server-aggregated so the console does not
   * need to slice large client-side lists.
   */
  async getActivityStats() {
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - 6);
    since.setUTCHours(0, 0, 0, 0);

    const dayOf = (date: Date) => {
      const key = date.toISOString().slice(0, 10);
      return key;
    };

    const aggregate = async (
      model: 'serviceRequest' | 'booking' | 'quotation' | 'sparePartOrder',
    ) => {
      const rows = await (this.prisma as any)[model].findMany({
        where: { createdAt: { gte: since } },
        select: { createdAt: true },
      });
      const counts: Record<string, number> = {};
      for (const row of rows) {
        const key = dayOf(row.createdAt);
        counts[key] = (counts[key] || 0) + 1;
      }
      return counts;
    };

    const [
      requests,
      bookings,
      quotations,
      sparePartOrders,
      totalUsers,
      totalProviders,
    ] = await Promise.all([
      aggregate('serviceRequest'),
      aggregate('booking'),
      aggregate('quotation'),
      aggregate('sparePartOrder'),
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.prisma.providerProfile.count({ where: { deletedAt: null } }),
    ]);

    const days: { date: string; requests: number; bookings: number; quotations: number; sparePartOrders: number }[] = [];
    for (let i = 6; i >= 0; i -= 1) {
      const date = new Date();
      date.setUTCDate(date.getUTCDate() - i);
      const key = date.toISOString().slice(0, 10);
      days.push({
        date: key,
        requests: requests[key] || 0,
        bookings: bookings[key] || 0,
        quotations: quotations[key] || 0,
        sparePartOrders: sparePartOrders[key] || 0,
      });
    }

    return {
      days,
      totals: {
        users: totalUsers,
        providers: totalProviders,
      },
    };
  }

  /**
   * Find anything by its Weyro reference number (e.g. J-261127-0042-6) and summarise it:
   * what it is, its status, amount, who is involved and the linked reference numbers.
   */
  async lookup(text: string) {
    const parsed = parseRef(text);
    if (!parsed) {
      throw new BadRequestException(
        'That is not a valid Weyro reference. Check the letters and numbers (like J-261127-0042-6) and try again.',
      );
    }
    const { ref, type, label } = parsed;
    const name = (p?: { firstName?: string | null; lastName?: string | null } | null) =>
      p ? [p.firstName, p.lastName].filter(Boolean).join(' ') || null : null;
    const money = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    const base = { ref, type, label };
    const notFound = () => new NotFoundException(`No ${label.toLowerCase()} has the reference ${ref}.`);

    switch (type) {
      case 'R': {
        const r = await this.prisma.serviceRequest.findUnique({
          where: { ref },
          include: { customer: true, quotations: { select: { ref: true } } },
        });
        if (!r) throw notFound();
        return { ...base, id: r.id, title: r.title, status: r.status, amount: null, createdAt: r.createdAt,
          customer: name(r.customer), provider: null, linked: r.quotations.map((q) => q.ref) };
      }
      case 'Q': {
        const q = await this.prisma.quotation.findUnique({
          where: { ref },
          include: { request: { select: { ref: true, title: true } }, provider: { select: { businessName: true } }, booking: { select: { ref: true } } },
        });
        if (!q) throw notFound();
        return { ...base, id: q.id, title: q.request.title, status: q.status, amount: money(q.totalCost), createdAt: q.createdAt,
          customer: null, provider: q.provider.businessName, linked: [q.request.ref, q.booking?.ref].filter(Boolean) };
      }
      case 'J': {
        const b = await this.prisma.booking.findUnique({
          where: { ref },
          include: {
            customer: true,
            provider: { select: { businessName: true } },
            quotation: { select: { ref: true, totalCost: true, request: { select: { ref: true, title: true } } } },
            payments: { select: { ref: true } },
          },
        });
        if (!b) throw notFound();
        return { ...base, id: b.id, title: b.quotation.request.title, status: b.status, amount: money(b.quotation.totalCost),
          createdAt: b.createdAt, customer: name(b.customer), provider: b.provider.businessName,
          linked: [b.quotation.request.ref, b.quotation.ref, ...b.payments.map((p) => p.ref)] };
      }
      case 'O': {
        const o = await this.prisma.sparePartOrder.findUnique({
          where: { ref },
          include: { customer: true, provider: { select: { businessName: true } }, sparePart: { select: { name: true } } },
        });
        if (!o) throw notFound();
        return { ...base, id: o.id, title: o.sparePart.name, status: o.status, amount: money(o.totalAmount), createdAt: o.createdAt,
          customer: name(o.customer), provider: o.provider.businessName, linked: [] as string[] };
      }
      case 'T': {
        const t = await this.prisma.driverBooking.findUnique({
          where: { ref },
          include: { customer: true, driver: { select: { businessName: true } } },
        });
        if (!t) throw notFound();
        return { ...base, id: t.id, title: t.pickupAddress, status: t.status, amount: money(t.totalAmount), createdAt: t.createdAt,
          customer: name(t.customer), provider: t.driver.businessName, linked: [] as string[] };
      }
      case 'P': {
        const p = await this.prisma.payment.findUnique({
          where: { ref },
          include: { booking: { select: { ref: true } }, refunds: { select: { ref: true } } },
        });
        if (!p) throw notFound();
        return { ...base, id: p.id, title: 'Payment', status: p.status, amount: money(p.amount), createdAt: p.createdAt,
          customer: null, provider: null, linked: [p.booking.ref, ...p.refunds.map((r) => r.ref)] };
      }
      case 'F': {
        const f = await this.prisma.refund.findUnique({
          where: { ref },
          include: { payment: { select: { ref: true, booking: { select: { ref: true } } } } },
        });
        if (!f) throw notFound();
        return { ...base, id: f.id, title: 'Refund', status: f.status, amount: money(f.amount), createdAt: f.createdAt,
          customer: null, provider: null, linked: [f.payment.ref, f.payment.booking.ref] };
      }
    }
  }

  /** Everything about one record for the admin detail screen (see record-detail.ts). */
  recordDetail(ref: string) {
    return recordDetail(this.prisma, ref);
  }
}
