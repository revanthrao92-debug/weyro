import { assertOwnedMediaKeys } from '../../common/media/media-key';
import { resolveRequestVehicle } from '../../common/serializers/request-vehicle';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  assertProviderNotSuspended,
  HIDDEN_WHILE_SUSPENDED,
} from '../../common/guards/verified-provider.guard';
import { PROVIDER_TYPE_CATEGORIES } from '@weyro/api-contracts';
import { addDays, buildDailyBuckets, summariseAnalytics } from './analytics';
import { istDayStart } from '../../common/utils/ist-day';
import { forecastEarnings } from './forecast';

/** Days are counted in Indian time, so a 1 am sale and "today" match the dealer's calendar. */
const IST_OFFSET_MINUTES = 330;
/** The forecast learns from up to six months of sales, whatever range the screen shows. */
const MODEL_DAYS = 183;
import { CacheService } from '../../common/redis/cache.service';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import {
  buildCursorWhere,
  decodeCursor,
  encodeCursor,
} from '../../common/utils/cursor';
import { toPublicProvider } from '../../common/serializers/public-provider';
import {
  SubmitVerificationDocumentsDto,
  UpdateProviderProfileDto,
} from './dto/providers.dto';

@Injectable()
export class ProvidersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
  ) {}

  private providerId(user: AuthUserPayload): string {
    if (!user.providerProfileId) {
      throw new ForbiddenException('Provider profile required');
    }
    return user.providerProfileId;
  }

  async getMyProfile(user: AuthUserPayload) {
    const id = this.providerId(user);
    const provider = await this.prisma.providerProfile.findUnique({
      where: { id },
      include: {
        user: { select: { email: true, phone: true, isActive: true } },
        _count: {
          select: {
            quotations: true,
            bookings: true,
            reviews: true,
            spareParts: true,
          },
        },
      },
    });

    if (!provider) {
      throw new NotFoundException('Provider profile not found');
    }

    // Admin-only fields stay out of the business's own view: who verified them (an admin user id),
    // the auditor's private notes, and the raw storage keys of their KYC files (only admins open
    // those, through signed links). The business just sees which documents it has submitted.
    const {
      user: account,
      _count,
      verifiedBy: _verifiedBy,
      auditorNotes: _auditorNotes,
      verificationDocuments,
      ...profile
    } = provider;
    return {
      ...profile,
      submittedDocuments: Object.keys((verificationDocuments as Record<string, unknown> | null) ?? {}),
      email: account.email,
      accountPhone: account.phone,
      isActive: account.isActive,
      counts: {
        quotations: _count.quotations,
        bookings: _count.bookings,
        reviews: _count.reviews,
        listings: _count.spareParts,
      },
    };
  }

  async getAnalytics(user: AuthUserPayload, days = 30) {
    const id = this.providerId(user);
    const periodDays = Math.min(90, Math.max(7, Math.round(days)));
    const now = new Date();
    const modelStart = addDays(now, -(MODEL_DAYS + 1));
    const todayStart = istDayStart(now);
    const periodStart = addDays(todayStart, -(periodDays - 1)); // first day shown on the chart
    const last28 = addDays(now, -28);

    const profile = await this.prisma.providerProfile.findUnique({
      where: { id },
      // Drivers switch on and off with driverProfile.isOnline, not the shop's isAvailable.
      select: { providerType: true, isAvailable: true, driverProfile: { select: { isOnline: true } } },
    });
    const categories =
      PROVIDER_TYPE_CATEGORIES[profile?.providerType as keyof typeof PROVIDER_TYPE_CATEGORIES] ?? [];
    const requestCount = (from: Date, to: Date) =>
      categories.length
        ? this.prisma.serviceRequest.count({
            where: { category: { in: categories as any }, deletedAt: null, createdAt: { gte: from, lt: to } },
          })
        : Promise.resolve(0);

    // Parts dealers earn from paid parts orders. Garages, mechanics and tow
    // trucks earn from finished jobs (the quote total on the day the job was
    // completed) PLUS any parts they sell in the shop: all money in.
    const isDriver = profile?.providerType === 'DRIVER';
    const earnsFromJobs = profile?.providerType !== 'PARTS_DEALER' && !isDriver;
    const partOrders = this.prisma.sparePartOrder.findMany({
      where: { providerId: id, deletedAt: null, paidAt: { gte: modelStart } },
      select: { totalAmount: true, paidAt: true, refundedAt: true, status: true },
      // shortcut: loads each order row; past ~20k orders in six months, group by day in SQL instead.
      take: 20000,
    });
    const jobs = earnsFromJobs
      ? this.prisma.booking
          .findMany({
            where: { providerId: id, deletedAt: null, status: 'COMPLETED', completedAt: { gte: modelStart } },
            select: { completedAt: true, quotation: { select: { totalCost: true } } },
            // shortcut: same per-row load as parts orders above.
            take: 20000,
          })
          .then((rows) =>
            rows.map((job) => ({ totalAmount: job.quotation.totalCost, paidAt: job.completedAt, refundedAt: null, status: 'PAID' })),
          )
      : Promise.resolve([]);
    // Drivers earn their share of each finished Driver Go trip.
    const trips = isDriver
      ? this.prisma.driverBooking
          .findMany({
            where: { driverId: id, deletedAt: null, status: 'COMPLETED', completedAt: { gte: modelStart } },
            select: { completedAt: true, driverEarning: true },
            // shortcut: same per-row load as above.
            take: 20000,
          })
          .then((rows) =>
            rows.map((trip) => ({ totalAmount: trip.driverEarning, paidAt: trip.completedAt, refundedAt: null, status: 'PAID' })),
          )
      : Promise.resolve([]);
    const ordersQuery = Promise.all([partOrders, jobs, trips]).then(([p, j, t]) => [...p, ...j, ...t]);

    const [
      orders,
      pendingAggregate,
      listings,
      quotesSent,
      quotesAccepted,
      pendingQuotes,
      decidedQuotes,
      allAccepted,
      unitsByPart,
      requestsLast7,
      requestsPrevious56,
    ] = await Promise.all([
      ordersQuery,
      this.prisma.sparePartOrder.aggregate({
        where: { providerId: id, status: 'PENDING', deletedAt: null },
        _sum: { totalAmount: true },
      }),
      this.prisma.sparePart.findMany({
        where: { providerId: id, deletedAt: null },
        select: { id: true, name: true, price: true, stockQuantity: true, isActive: true, kind: true },
      }),
      this.prisma.quotation.count({
        where: { providerId: id, deletedAt: null, createdAt: { gte: periodStart } },
      }),
      this.prisma.quotation.count({
        where: { providerId: id, deletedAt: null, status: 'ACCEPTED', createdAt: { gte: periodStart } },
      }),
      this.prisma.quotation.aggregate({
        where: { providerId: id, deletedAt: null, status: 'PENDING' },
        _sum: { totalCost: true },
        _count: true,
      }),
      this.prisma.quotation.count({
        where: { providerId: id, deletedAt: null, status: { in: ['ACCEPTED', 'REJECTED', 'EXPIRED'] } },
      }),
      this.prisma.quotation.count({
        where: { providerId: id, deletedAt: null, status: 'ACCEPTED' },
      }),
      this.prisma.sparePartOrder.groupBy({
        by: ['sparePartId'],
        where: { providerId: id, deletedAt: null, status: 'PAID', paidAt: { gte: last28 } },
        _sum: { quantity: true },
      }),
      requestCount(addDays(now, -7), now),
      requestCount(addDays(now, -63), addDays(now, -7)),
    ]);

    const analyticsOrders = orders.map((order) => ({
      ...order,
      totalAmount: Number(order.totalAmount),
    }));
    const allDays = buildDailyBuckets(analyticsOrders, MODEL_DAYS + 1, now, IST_OFFSET_MINUTES);
    const buckets = allDays.slice(-periodDays);
    const periodOrders = analyticsOrders.filter(
      (order) => order.paidAt && order.paidAt.getTime() >= periodStart.getTime(),
    );
    const summary = summariseAnalytics(buckets, periodOrders);
    const activeListings = listings.filter((item) => item.isActive);
    const unitsSold = new Map(unitsByPart.map((row) => [row.sparePartId, row._sum.quantity ?? 0]));

    const forecast = forecastEarnings({
      history: allDays.slice(0, -1), // today isn't over yet
      shopOpen: isDriver ? (profile?.driverProfile?.isOnline ?? false) : (profile?.isAvailable ?? true),
      closedText: isDriver
        ? { label: 'You are offline', detail: 'Customers cannot book you until you go online. This forecast is ₹0 until then.' }
        : undefined,
      // Only physical parts have stock to run out of (service packages don't).
      parts: activeListings.filter((item) => item.kind !== 'PACKAGE').map((item) => ({
        name: item.name,
        price: Number(item.price),
        stock: item.stockQuantity,
        unitsLast28: unitsSold.get(item.id) ?? 0,
      })),
      quotes: {
        pendingTotal: Number(pendingQuotes._sum.totalCost ?? 0),
        pendingCount: pendingQuotes._count,
        accepted: allAccepted,
        decided: decidedQuotes,
      },
      demand: { last7: requestsLast7, previous56: requestsPrevious56 },
      requestWord: isDriver
        ? 'trip'
        : earnsFromJobs
          ? profile?.providerType === 'TOWING'
            ? 'towing'
            : profile?.providerType === 'ROADSIDE'
              ? 'roadside'
              : profile?.providerType === 'DETAILING_STUDIO'
                ? 'detailing'
                : 'repair'
          : 'part',
    });

    return {
      periodDays,
      currency: 'INR',
      /** What the money comes from: 'jobs' (garage, mechanic, towing) or 'parts' (dealer). */
      earningsFrom: isDriver ? 'trips' : earnsFromJobs ? 'jobs' : 'parts',
      summary: {
        ...summary,
        pendingValue: Number(pendingAggregate._sum.totalAmount ?? 0),
        inventoryValue:
          Math.round(
            activeListings.reduce((sum, item) => sum + Number(item.price) * item.stockQuantity, 0) * 100,
          ) / 100,
        activeListings: activeListings.length,
        lowStockListings: activeListings.filter((item) => item.stockQuantity <= 3).length,
        quotesSent,
        quotesAccepted,
        quoteConversionRate:
          quotesSent === 0 ? 0 : Math.round((quotesAccepted / quotesSent) * 1000) / 10,
      },
      buckets,
      forecast,
    };
  }

  async getDashboard(user: AuthUserPayload) {
    const id = this.providerId(user);
    const provider = await this.prisma.providerProfile.findUnique({
      where: { id },
      select: {
        id: true,
        businessName: true,
        providerType: true,
        verificationStatus: true,
        isAvailable: true,
        avgRating: true,
        totalReviews: true,
        completedJobs: true,
        serviceRadiusKm: true,
      },
    });
    if (!provider) {
      throw new NotFoundException('Provider profile not found');
    }

    const categories =
      PROVIDER_TYPE_CATEGORIES[
        provider.providerType as keyof typeof PROVIDER_TYPE_CATEGORIES
      ] ?? [];

    // Indian day: the server runs in UTC (midnight there is 05:30 IST).
    const dayStart = istDayStart();
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);

    const [
      openRequests,
      pendingQuotes,
      pendingOrders,
      listings,
      recentOrders,
      recentQuotes,
      paidAggregate,
      todayPaidAggregate,
      activeJobs,
      completedJobs,
      todayJobs,
      recentBookings,
    ] = await Promise.all([
      categories.length
        ? this.prisma.serviceRequest.count({
            where: {
              category: { in: categories as any },
              status: { in: ['OPEN', 'QUOTES_RECEIVED'] },
              deletedAt: null,
            },
          })
        : Promise.resolve(0),
      this.prisma.quotation.count({
        where: { providerId: id, status: 'PENDING', deletedAt: null },
      }),
      this.prisma.sparePartOrder.count({
        where: {
          providerId: id,
          status: 'PAID',
          fulfillmentStatus: { notIn: ['DELIVERED', 'CANCELLED'] },
          deletedAt: null,
        },
      }),
      this.prisma.sparePart.findMany({
        where: { providerId: id, deletedAt: null },
        select: { price: true, stockQuantity: true, isActive: true },
      }),
      this.prisma.sparePartOrder.findMany({
        where: { providerId: id, status: 'PAID', deletedAt: null },
        orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
        take: 4,
        select: {
          id: true,
          totalAmount: true,
          status: true,
          fulfillmentStatus: true,
          createdAt: true,
          sparePart: { select: { name: true, partNumber: true } },
          customer: { select: { firstName: true, lastName: true } },
        },
      }),
      this.prisma.quotation.findMany({
        where: { providerId: id, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 4,
        select: {
          id: true,
          totalCost: true,
          status: true,
          createdAt: true,
          request: { select: { id: true, title: true, category: true } },
        },
      }),
      this.prisma.sparePartOrder.aggregate({
        where: { providerId: id, status: 'PAID', deletedAt: null },
        _sum: { totalAmount: true },
      }),
      this.prisma.sparePartOrder.aggregate({
        where: {
          providerId: id,
          status: 'PAID',
          deletedAt: null,
          paidAt: { gte: dayStart },
        },
        _sum: { totalAmount: true },
      }),
      this.prisma.booking.count({
        where: {
          providerId: id,
          deletedAt: null,
          status: { in: ['CONFIRMED', 'PROVIDER_EN_ROUTE', 'IN_PROGRESS'] },
        },
      }),
      this.prisma.booking.count({
        where: { providerId: id, deletedAt: null, status: 'COMPLETED' },
      }),
      this.prisma.booking.count({
        where: {
          providerId: id,
          deletedAt: null,
          status: { in: ['CONFIRMED', 'PROVIDER_EN_ROUTE', 'IN_PROGRESS'] },
          scheduledAt: { gte: dayStart, lt: dayEnd },
        },
      }),
      this.prisma.booking.findMany({
        where: { providerId: id, deletedAt: null },
        orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'desc' }],
        take: 4,
        include: {
          customer: { select: { firstName: true, lastName: true } },
          quotation: {
            include: {
              request: {
                include: { vehicle: { select: { make: true, model: true, year: true } } },
              },
            },
          },
        },
      }),
    ]);

    // H2: a suspended business keeps its numbers but sees no customer details (same as the booking views).
    const suspended = provider.verificationStatus === 'SUSPENDED';
    const hiddenCustomer = { firstName: 'Customer', lastName: '' };
    const activeListings = listings.filter((item) => item.isActive).length;
    const lowStock = listings.filter(
      (item) => item.isActive && item.stockQuantity <= 3,
    ).length;
    const inventoryValue = listings
      .filter((item) => item.isActive)
      .reduce(
        (sum, item) => sum + Number(item.price) * item.stockQuantity,
        0,
      );

    return {
      provider,
      counts: {
        openRequests,
        pendingQuotes,
        pendingOrders,
        activeListings,
        lowStock,
      },
      revenue: {
        paidTotal: Number(paidAggregate._sum.totalAmount ?? 0),
        todayPaid: Number(todayPaidAggregate._sum.totalAmount ?? 0),
        inventoryValue: Math.round(inventoryValue * 100) / 100,
      },
      recentOrders: recentOrders.map((order) => ({
        ...order,
        ...(suspended && order.customer ? { customer: hiddenCustomer } : {}),
        totalAmount: Number(order.totalAmount),
      })),
      recentQuotes: recentQuotes.map((quote) => ({
        ...quote,
        totalCost: Number(quote.totalCost),
      })),
      jobs: {
        active: activeJobs,
        completed: completedJobs,
        today: todayJobs,
        recent: recentBookings.map((booking) => ({
          id: booking.id,
          status: booking.status,
          scheduledAt: booking.scheduledAt,
          createdAt: booking.createdAt,
          completedAt: booking.completedAt,
          customer: suspended && booking.customer ? hiddenCustomer : booking.customer,
          request: booking.quotation?.request
            ? {
                id: booking.quotation.request.id,
                title: booking.quotation.request.title,
                category: booking.quotation.request.category,
                address: suspended ? HIDDEN_WHILE_SUSPENDED : booking.quotation.request.address,
                // C4: saved vehicle or the request's free-form make/model/year.
                vehicle: (() => {
                  const v = resolveRequestVehicle(booking.quotation.request);
                  return v ? { make: v.make, model: v.model, year: v.year } : null;
                })(),
              }
            : null,
          totalCost: Number(booking.quotation?.totalCost ?? 0),
        })),
      },
    };
  }

  async updateMyProfile(
    user: AuthUserPayload,
    dto: UpdateProviderProfileDto,
  ) {
    const id = this.providerId(user);
    // A suspended business can't change its public page or go available again. One conditional
    // write, so a suspension landing mid-request can't be followed by this edit.
    const { count } = await this.prisma.providerProfile.updateMany({
      where: { id, verificationStatus: { not: 'SUSPENDED' } },
      data: dto,
    });
    if (count !== 1) {
      await assertProviderNotSuspended(this.prisma, id); // throws the usual suspension message
      throw new NotFoundException('Provider profile not found');
    }
    await this.cache.del(`provider:public:${id}`);
    // M7: same shape as GET /providers/me, never the raw row (auditor notes, KYC keys, verifiedBy).
    return this.getMyProfile(user);
  }

  /**
   * Provider submits private KYC document keys. Submitting documents only puts
   * the account back in the review queue; it never marks the provider verified.
   */
  async submitVerificationDocuments(
    user: AuthUserPayload,
    dto: SubmitVerificationDocumentsDto,
  ) {
    const id = this.providerId(user);
    const provider = await this.prisma.providerProfile.findUnique({
      where: { id },
      select: { verificationStatus: true },
    });

    if (!provider) {
      throw new NotFoundException('Provider profile not found');
    }
    if (provider.verificationStatus === 'SUSPENDED') {
      throw new ForbiddenException(
        'Suspended providers cannot submit new verification documents',
      );
    }

    const ownPrefix = `verification-documents/${user.sub}/`;
    const documents: Record<string, string> = {};
    for (const document of dto.documents) {
      if (!document.key.startsWith(ownPrefix) || document.key.includes('..')) {
        throw new BadRequestException(
          'Document keys must be uploads owned by your account',
        );
      }
      documents[document.label] = document.key;
    }
    // H4: documents must also be finalized uploads (object exists, passed validation).
    await assertOwnedMediaKeys(
      this.prisma,
      user.sub,
      Object.values(documents),
      ['verification-documents'],
    );

    // Compare-and-set on the status read above: a suspension made while this request was checking
    // the documents must not be overwritten with PENDING.
    const { count } = await this.prisma.providerProfile.updateMany({
      where: { id, verificationStatus: provider.verificationStatus },
      data: {
        verificationDocuments: documents,
        verificationStatus: 'PENDING',
        verifiedAt: null,
        verifiedBy: null,
        auditorNotes: null,
      },
    });
    if (count !== 1) {
      throw new ConflictException('Your verification status just changed. Refresh and try again.');
    }

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        actorRole: user.role,
        action: 'provider.documents.submit',
        entityType: 'ProviderProfile',
        entityId: id,
        oldValues: { status: provider.verificationStatus },
        newValues: {
          status: 'PENDING',
          documentCount: dto.documents.length,
        },
      },
    });

    await this.cache.del(`provider:public:${id}`);
    return {
      verificationStatus: 'PENDING',
      documentCount: dto.documents.length,
    };
  }

  /**
   * Public provider page. Deliberately excludes phone, exact address and KYC
   * documents: customers only get the marketing-safe projection.
   */
  async getPublicProfile(id: string) {
    return this.cache.getOrSet(
      `provider:public:${id}`,
      300, // 5 min TTL
      async () => {
        return this._loadPublicProfile(id);
      },
    );
  }

  private async _loadPublicProfile(id: string) {
    const provider = await this.prisma.providerProfile.findFirst({
      where: { id, deletedAt: null },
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
        towingVehicleTypes: true,
        maxVehicleWeightKg: true,
        towingBaseFee: true,
        towingPerKmFee: true,
      },
    });

    if (!provider) {
      throw new NotFoundException('Provider not found');
    }

    const base = toPublicProvider(provider);
    return {
      ...base,
      towingVehicleTypes: provider.towingVehicleTypes,
      maxVehicleWeightKg: provider.maxVehicleWeightKg ?? null,
      towingBaseFee: provider.towingBaseFee
        ? Number(provider.towingBaseFee)
        : null,
      towingPerKmFee: provider.towingPerKmFee
        ? Number(provider.towingPerKmFee)
        : null,
    };
  }

  async getPublicReviews(id: string, cursor?: string, limit: number = 20) {
    const boundedLimit = Math.min(50, Math.max(1, limit));
    const cursorTuple = cursor ? decodeCursor(cursor) : null;

    const provider = await this.prisma.providerProfile.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    if (!provider) {
      throw new NotFoundException('Provider not found');
    }

    const reviews = await this.prisma.review.findMany({
      where: {
        ...buildCursorWhere(cursorTuple),
        providerId: id,
        status: 'ACTIVE',
        deletedAt: null,
      },
      take: boundedLimit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        rating: true,
        comment: true,
        createdAt: true,
        customer: { select: { firstName: true, lastName: true } },
      },
    });

    return {
      items: reviews.map((review) => ({
        id: review.id,
        rating: review.rating,
        comment: review.comment,
        createdAt: review.createdAt.toISOString(),
        customerName: `${review.customer.firstName} ${
          review.customer.lastName
            ? `${review.customer.lastName.charAt(0)}.`
            : ''
        }`.trim(),
      })),
      nextCursor:
        reviews.length === boundedLimit
          ? encodeCursor({
              createdAt: reviews[reviews.length - 1].createdAt.toISOString(),
              id: reviews[reviews.length - 1].id,
            })
          : null,
    };
  }
}
