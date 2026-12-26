import { assertSameWorld, isDemoUser } from '../../common/safety/demo';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  HIDDEN_WHILE_SUSPENDED,
  assertProviderNotSuspended,
  isProviderSuspended,
} from '../../common/guards/verified-provider.guard';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateSparePartDto,
  CreateSparePartOrderDto,
  UpdateFulfillmentDto,
  UpdateSparePartDto,
  VerifySparePartOrderDto,
} from './dto/spare-parts.dto';
import {
  canTransitionFulfillment,
  type FulfillmentState,
} from './fulfillment-state';
import {
  computeProviderBadge,
} from '@weyro/api-contracts';
import { refundCancelledSpareOrder, restockRefundedOrder, settleSparePartOrderPayment } from '../payments/settle-payment';
import { refundPromise } from '../payments/refund-mode';
import { assertOwnedMediaKeys, MEDIA_FOLDERS_BY_USE } from '../../common/media/media-key';
import {
  notifyOrderCancelled,
  notifyOrderPlaced,
  notifyOrderRefunded,
} from './spare-part-notifications';
import { NotificationsService } from '../notifications/notifications.service';
import { PAYMENT_GATEWAY, PaymentGateway } from '../payments/interfaces/payment-gateway.interface';
import {
  buildCursorWhere,
  decodeCursor,
  nextPageCursor,
} from '../../common/utils/cursor';
import { env } from '../../config/env.config';
import { ensureCaptured } from '../payments/ensure-captured';

/** H2: buyer details a suspended dealer no longer sees. */
function redactOrderForSuspendedDealer<T extends Record<string, any>>(order: T): T {
  return {
    ...order,
    shippingName: order.shippingName ? HIDDEN_WHILE_SUSPENDED : order.shippingName,
    shippingPhone: order.shippingPhone ? HIDDEN_WHILE_SUSPENDED : order.shippingPhone,
    shippingAddress: order.shippingAddress ? HIDDEN_WHILE_SUSPENDED : order.shippingAddress,
    shippingCity: order.shippingCity ? HIDDEN_WHILE_SUSPENDED : order.shippingCity,
    shippingPincode: order.shippingPincode ? HIDDEN_WHILE_SUSPENDED : order.shippingPincode,
    customer: order.customer ? { firstName: 'Customer', lastName: '' } : order.customer,
  };
}

@Injectable()
export class SparePartsService {
  private readonly logger = new Logger(SparePartsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly notifications: NotificationsService,
  ) {}

  private async notificationContext(order: {
    id: string;
    ref?: string;
    sparePartId: string;
    customerId: string;
    providerId: string;
    quantity: number;
    totalAmount: unknown;
  }) {
    const [part, customer, provider] = await Promise.all([
      this.prisma.sparePart.findUnique({
        where: { id: order.sparePartId },
        select: { name: true },
      }),
      this.prisma.customerProfile.findUnique({
        where: { id: order.customerId },
        select: { userId: true },
      }),
      this.prisma.providerProfile.findUnique({
        where: { id: order.providerId },
        select: { userId: true },
      }),
    ]);

    return {
      orderId: order.id,
      ref: order.ref,
      partName: part?.name ?? 'your order',
      totalAmount: Number(order.totalAmount),
      quantity: order.quantity,
      customerUserId: customer?.userId,
      providerUserId: provider?.userId,
    };
  }

  async findAll(params: {
    /** Signed-in viewer, if any: a demo account sees only demo dealers' parts, everyone else only real ones (audit #21). */
    viewerUserId?: string;
    search?: string;
    make?: string;
    model?: string;
    condition?: string;
    kind?: string;
    cursor?: string;
    limit?: number;
  }) {
    const boundedLimit = Math.min(50, Math.max(1, params.limit || 20));
    const where: any = {
      isActive: true,
      deletedAt: null,
      // A deleted dealer's listings disappear with it.
      provider: {
        verificationStatus: 'VERIFIED',
        deletedAt: null,
        user: { isDemo: await isDemoUser(this.prisma, params.viewerUserId) },
      },
    };
    const cursorTuple = params.cursor ? decodeCursor(params.cursor) : null;

    if (params.condition) {
      where.condition = params.condition;
    }

    if (params.kind) {
      where.kind = params.kind;
    }

    if (params.search) {
      where.OR = [
        { name: { contains: params.search, mode: 'insensitive' } },
        { partNumber: { contains: params.search, mode: 'insensitive' } },
      ];
    }

    if (params.make) {
      where.compatibleMakes = { has: params.make };
    }

    if (params.model) {
      where.compatibleModels = { has: params.model };
    }

    const items = await this.prisma.sparePart.findMany({
      where: {
        ...buildCursorWhere(cursorTuple),
        ...where,
      },
      take: boundedLimit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        provider: {
          select: {
            id: true,
            businessName: true,
            verificationStatus: true,
            avgRating: true,
            completedJobs: true,
            isAvailable: true,
          },
        },
      },
    });

    const itemsWithBadge = items.map((item: any) => {
      const { stockQuantity, ...rest } = item;
      return {
        ...rest,
        inStock: stockQuantity > 0,
        provider: {
        ...item.provider,
          badge: computeProviderBadge({
            verificationStatus: item.provider.verificationStatus,
            avgRating: item.provider.avgRating,
            completedJobs: item.provider.completedJobs,
            isAvailable: item.provider.isAvailable,
          }),
        },
      };
    });

    return {
      items: itemsWithBadge,
      nextCursor: nextPageCursor(items, boundedLimit),
    };
  }

  async findOne(id: string, viewerUserId?: string) {
    const part = await this.prisma.sparePart.findFirst({
      where: {
        id,
        isActive: true,
        deletedAt: null,
        // Audit #21: same world as the catalogue (a demo part isn't there for real shoppers).
        provider: {
          verificationStatus: 'VERIFIED',
          deletedAt: null,
          user: { isDemo: await isDemoUser(this.prisma, viewerUserId) },
        },
      },
      include: {
        provider: {
          select: {
            id: true,
            businessName: true,
            verificationStatus: true,
            avgRating: true,
            completedJobs: true,
            isAvailable: true,
          },
        },
      },
    });

    if (!part) {
      throw new NotFoundException(`Spare part with ID ${id} not found`);
    }

    const { stockQuantity, ...rest } = part;
    return {
      ...rest,
      inStock: stockQuantity > 0,
      provider: {
        ...part.provider,
        badge: computeProviderBadge({
          verificationStatus: part.provider.verificationStatus,
          avgRating: part.provider.avgRating,
          completedJobs: part.provider.completedJobs,
          isAvailable: part.provider.isAvailable,
        }),
      },
    };
  }

  async create(providerId: string, dto: CreateSparePartDto, ownerUserId?: string) {
    const [imageKey] = dto.imageUrl
      ? await assertOwnedMediaKeys(this.prisma, ownerUserId ?? providerId, [dto.imageUrl], MEDIA_FOLDERS_BY_USE.part)
      : [];
    return this.prisma.sparePart.create({
      data: {
        providerId,
        name: dto.name,
        partNumber: dto.partNumber,
        compatibleMakes: dto.compatibleMakes,
        compatibleModels: dto.compatibleModels,
        condition: dto.condition as any,
        price: dto.price,
        stockQuantity: dto.kind === 'PACKAGE' ? 1 : dto.stockQuantity,
        imageUrl: imageKey,
        kind: dto.kind ?? 'PART',
        description: dto.description,
        estimatedMinutes: dto.estimatedMinutes,
      },
    });
  }

  async findMineOne(providerId: string | undefined, role: string, id: string) {
    const part = await this.prisma.sparePart.findFirst({
      where: {
        id,
        deletedAt: null,
        // Owner only (admins may open any); another dealer's part reads as not found.
        ...(role === 'ADMIN' && !providerId ? {} : { providerId: providerId ?? 'none' }),
      },
    });
    if (!part) {
      throw new NotFoundException(`Spare part with ID ${id} not found`);
    }
    return part;
  }

  async findMine(
    providerId: string | undefined,
    role: string,
    cursor?: string,
    limit?: number,
  ) {
    const boundedLimit = Math.min(50, Math.max(1, limit || 20));
    const cursorTuple = cursor ? decodeCursor(cursor) : null;

    const items = await this.prisma.sparePart.findMany({
      where: {
        ...buildCursorWhere(cursorTuple),
        deletedAt: null,
        ...(role === 'ADMIN' && !providerId
          ? {}
          : { providerId: providerId ?? 'none' }),
      },
      take: boundedLimit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        _count: { select: { orders: true } },
      },
    });

    return {
      items: items.map(({ _count, ...item }) => ({
        ...item,
        ordersCount: _count.orders,
      })),
      nextCursor: nextPageCursor(items, boundedLimit),
    };
  }

  private async assertOwnership(
    id: string,
    user: { role: string; providerProfileId?: string },
  ) {
    const part = await this.prisma.sparePart.findFirst({
      where: { id, deletedAt: null },
    });

    if (!part) {
      throw new NotFoundException(`Spare part with ID ${id} not found`);
    }

    if (
      user.role !== 'ADMIN' &&
      (!user.providerProfileId || part.providerId !== user.providerProfileId)
    ) {
      throw new ForbiddenException('You do not own this listing');
    }

    return part;
  }

  async update(
    id: string,
    user: { role: string; providerProfileId?: string; sub?: string },
    dto: UpdateSparePartDto,
  ) {
    const part = await this.assertOwnership(id, user);
    const { stockDelta, ...fields } = dto;
    const kind = fields.kind ?? part.kind;

    if (stockDelta !== undefined) {
      if (kind === 'PACKAGE') {
        throw new BadRequestException('Service packages have no stock');
      }
      // Relative and conditional: adds to whatever the stock is NOW, and a
      // decrease can never take it below 0.
      const changed = await this.prisma.sparePart.updateMany({
        where: { id, stockQuantity: { gte: Math.max(0, -stockDelta) } },
        data: { stockQuantity: { increment: stockDelta } },
      });
      if (changed.count === 0) {
        throw new ConflictException('Stock is already 0');
      }
      if (Object.keys(fields).length === 0) {
        return this.prisma.sparePart.findUniqueOrThrow({ where: { id } });
      }
    }

    const [imageKey] = fields.imageUrl
      ? await assertOwnedMediaKeys(this.prisma, user.sub ?? '', [fields.imageUrl], MEDIA_FOLDERS_BY_USE.part)
      : [];

    return this.prisma.sparePart.update({
      where: { id },
      data: {
        ...fields,
        imageUrl: fields.imageUrl === undefined ? undefined : imageKey,
        condition: fields.condition as any,
        stockQuantity:
          kind === 'PACKAGE'
            ? 1
            : fields.stockQuantity !== undefined
              ? fields.stockQuantity
              : undefined,
      },
    });
  }

  async remove(id: string, user: { role: string; providerProfileId?: string }) {
    await this.assertOwnership(id, user);

    await this.prisma.sparePart.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });

    return { deleted: true };
  }

  async createOrder(
    partId: string,
    customerId: string,
    dto: CreateSparePartOrderDto,
  ) {
    const part = await this.prisma.sparePart.findFirst({
      where: { id: partId, isActive: true, deletedAt: null, provider: { deletedAt: null } },
      include: {
        provider: {
          select: { verificationStatus: true, isAvailable: true, userId: true },
        },
      },
    });

    if (!part) {
      throw new NotFoundException(`Spare part with ID ${partId} not found`);
    }
    // Audit #21: a real customer can't order from a demo dealer, nor the reverse.
    const buyer = await this.prisma.customerProfile.findUnique({ where: { id: customerId }, select: { userId: true } });
    await assertSameWorld(this.prisma, buyer?.userId, part.provider.userId, 'This part');

    if (part.provider.verificationStatus !== 'VERIFIED') {
      throw new ForbiddenException(
        'This dealer is not verified and cannot accept orders',
      );
    }

    if (!part.provider.isAvailable) {
      throw new ConflictException('This dealer is currently closed');
    }

    // Packages are booked once; stock checks only apply to physical parts
    const quantity = part.kind === 'PACKAGE' ? 1 : dto.quantity;

    if (part.stockQuantity < quantity) {
      throw new ConflictException(
        `Only ${part.stockQuantity} unit(s) left in stock`,
      );
    }

    // Counted in paise: 10.03 × 3 as a plain number is 30.08999…, which never equals the saved 30.09.
    const totalAmount = (Math.round(Number(part.price) * 100) * quantity) / 100;

    // FAILED too: it can still be paid, so a second order next to it could charge the customer twice.
    const unpaid: Prisma.SparePartOrderWhereInput = {
      sparePartId: partId,
      customerId,
      status: { in: ['PENDING', 'FAILED'] },
      deletedAt: null,
    };
    // Reuse an open gateway order so retries don't create duplicate charges,
    // but only for the SAME order: a new quantity or address must not be
    // silently replaced by the old one (charged for 1 after asking for 3), nor
    // may a new price. A day at most: the reconcile job stops looking for a
    // lost payment when the order is a week old.
    const same: Prisma.SparePartOrderWhereInput = {
      ...unpaid,
      quantity,
      totalAmount,
      shippingName: dto.shippingName ?? null,
      shippingPhone: dto.shippingPhone ?? null,
      shippingAddress: dto.shippingAddress ?? null,
      shippingCity: dto.shippingCity ?? null,
      shippingPincode: dto.shippingPincode ?? null,
      gatewayOrderId: { not: null },
      createdAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) },
    };
    const newestSame = { where: same, orderBy: { createdAt: 'desc' as const } };

    const unpaidBefore = await this.prisma.sparePartOrder.findMany({ where: unpaid, select: { id: true } });
    // Asked before the transaction, so no lock is held while Razorpay answers.
    const gatewayOrder = (await this.prisma.sparePartOrder.findFirst(newestSame))
      ? null
      : await this.gateway.createOrder({
          amountInPaise: Math.round(totalAmount * 100),
          currency: 'INR',
          receipt: `rcpt_sp_${partId.substring(0, 8)}`,
          notes: { sparePartId: partId, customerId },
        });

    const { order, isNew } = await this.prisma.$transaction(async (tx) => {
      // One purchase at a time per customer: two phones buying at once must end up on one order.
      const locked = await tx.$executeRaw`SELECT 1 FROM "customer_profiles" WHERE "id" = ${customerId} AND "deletedAt" IS NULL FOR NO KEY UPDATE`;
      if (!locked) throw new ConflictException('This account can no longer place orders.');
      const reused = await tx.sparePartOrder.findFirst(newestSame);
      const superseded = await tx.sparePartOrder.findMany({
        where: { ...unpaid, id: { not: reused?.id } },
        select: { id: true },
      });
      // If a cancelled one still gets paid somehow, the captured-payment
      // webhook refunds it (or puts it on the admin's list).
      const cancelled = await tx.sparePartOrder.updateMany({
        where: { id: { in: superseded.map((o) => o.id) }, status: { in: ['PENDING', 'FAILED'] } },
        data: { status: 'CANCELLED', fulfillmentStatus: 'CANCELLED' },
      });
      const justPaid = await tx.sparePartOrder.count({
        where: { id: { in: unpaidBefore.map((o) => o.id) }, status: 'PAID' },
      });
      // An earlier order was paid or cancelled this very moment: don't sell the part a second time.
      if (justPaid > 0 || cancelled.count !== superseded.length || (!reused && !gatewayOrder)) {
        throw new ConflictException('Your earlier order for this part just changed. Check your orders, then try again.');
      }
      if (reused) return { order: reused, isNew: false };

      const created = await tx.sparePartOrder.create({
        data: {
          sparePartId: partId,
          providerId: part.providerId,
          customerId,
          quantity,
          unitPrice: part.price,
          totalAmount,
          currency: 'INR',
          status: 'PENDING',
          fulfillmentStatus: 'PENDING',
          shippingName: dto.shippingName,
          shippingPhone: dto.shippingPhone,
          shippingAddress: dto.shippingAddress,
          shippingCity: dto.shippingCity,
          shippingPincode: dto.shippingPincode,
          gatewayOrderId: gatewayOrder!.orderId,
        },
      });
      return { order: created, isNew: true };
    });

    if (isNew) {
      void this.notificationContext(order)
        .then((context) => notifyOrderPlaced(this.notifications, context))
        .catch(() => {});
    }

    return {
      orderId: order.id,
      quantity: order.quantity,
      totalAmount: Number(order.totalAmount),
      currency: order.currency,
      razorpayOrderId: order.gatewayOrderId as string,
      keyId: env.RAZORPAY_KEY_ID || 'rzp_test_mock',
    };
  }

  async verifyOrderPayment(orderId: string, customerId: string | null, dto: VerifySparePartOrderDto) {
    const order = await this.prisma.sparePartOrder.findUnique({
      where: { id: orderId },
    });

    if (!order || order.deletedAt) {
      throw new NotFoundException(`Spare part order ${orderId} not found`);
    }

    if (!customerId) {
      throw new ForbiddenException('Customer profile required to verify payment');
    }
    if (order.customerId !== customerId && customerId !== 'ADMIN') {
      throw new ForbiddenException('Only the order customer can verify payment');
    }

    if (order.status === 'PAID') {
      return { orderId: order.id, status: 'ALREADY_PAID' };
    }

    // FAILED stays payable: Razorpay allows another attempt on the same order after a failed one.
    if (order.status !== 'PENDING' && order.status !== 'FAILED') {
      throw new ConflictException('Order is no longer payable');
    }

    if (order.gatewayOrderId && order.gatewayOrderId !== dto.razorpayOrderId) {
      throw new BadRequestException('Mismatched gateway order ID');
    }

    const isValid = this.gateway.verifyPaymentSignature({
      orderId: dto.razorpayOrderId,
      paymentId: dto.razorpayPaymentId,
      signature: dto.razorpaySignature,
    });

    if (!isValid) {
      throw new BadRequestException('Invalid payment signature');
    }

    // H2: authoritative confirmation from Razorpay — bind amount, currency
    // and order id to the local record before settling (signature alone
    // doesn't prove this payment was for this amount).
    let remote;
    try {
      remote = await this.gateway.fetchPayment(dto.razorpayPaymentId);
    } catch (err: any) {
      throw new BadRequestException(
        `Unable to confirm payment with the gateway: ${err?.message ?? 'fetch failed'}`,
      );
    }

    if (this.gateway.supportsServerBinding()) {
      const localMinor = Math.round(Number(order.totalAmount) * 100);
      if (
        remote.order_id !== dto.razorpayOrderId ||
        remote.order_id !== order.gatewayOrderId ||
        remote.amount !== localMinor ||
        remote.currency !== order.currency ||
        !['captured', 'authorized'].includes(remote.status)
      ) {
        throw new BadRequestException(
          'Gateway payment amount, currency, order or status does not match this record',
        );
      }
      // `authorized` only reserves the money: capture it before the order counts as paid.
      try {
        remote = await ensureCaptured(this.gateway, remote, localMinor, order.currency);
      } catch (err: any) {
        throw new BadRequestException(err?.message ?? 'Gateway payment is not captured');
      }
    }

    // STEP 1: shared idempotent settlement (same fn the webhook uses)
    const settled = await this.prisma.$transaction((tx) =>
      settleSparePartOrderPayment(
        tx,
        { orderId: order.id, sparePartId: order.sparePartId, quantity: order.quantity },
        { gatewayPaymentId: dto.razorpayPaymentId, gatewayOrderId: dto.razorpayOrderId },
      ),
    );

    if (settled.outOfStock) {
      await refundCancelledSpareOrder(this.prisma, this.gateway, {
        orderId: order.id,
        gatewayPaymentId: dto.razorpayPaymentId,
        amount: order.totalAmount,
        reason: 'sold_out_after_capture',
      });
      throw new ConflictException(
        `Sorry, this part sold out just before your payment went through. ${refundPromise()}`,
      );
    }
    // Cancelled while the payment was finishing: the webhook (or the every-minute check) refunds it, or
    // puts it on the admin's list.
    if (!settled.applied && !settled.alreadySettled) {
      throw new ConflictException(
        `This order was cancelled before the payment finished. ${refundPromise()}`,
      );
    }

    const updated =
      settled.status === 'PAID'
        ? await this.prisma.sparePartOrder.findUniqueOrThrow({ where: { id: order.id } })
        : { id: order.id, status: settled.status ?? 'ALREADY_PAID' };

    return updated;
  }

  async cancelOrder(
    orderId: string,
    customerId: string | null,
    isAdmin: boolean,
  ) {
    const order = await this.prisma.sparePartOrder.findUnique({
      where: { id: orderId },
    });

    if (!order || order.deletedAt) {
      throw new NotFoundException(`Spare part order ${orderId} not found`);
    }

    if (!isAdmin && order.customerId !== customerId) {
      throw new ForbiddenException('Only the order customer can cancel it');
    }

    // Cancelling is idempotent for an already-cancelled order
    if (order.status === 'CANCELLED') {
      return { orderId: order.id, status: 'CANCELLED' };
    }

    // Unpaid orders (a failed payment included) never reserved stock, so cancellation is a status flip.
    // Paid orders must go through the refund path instead.
    if (order.status !== 'PENDING' && order.status !== 'FAILED') {
      throw new ConflictException(
        `Cannot cancel an order in ${order.status} status`,
      );
    }

    const claimed = await this.prisma.sparePartOrder.updateMany({
      where: { id: order.id, status: { in: ['PENDING', 'FAILED'] } },
      data: { status: 'CANCELLED' },
    });

    if (claimed.count === 0) {
      throw new ConflictException('Order is no longer cancellable');
    }

    void this.notificationContext(order)
      .then((context) => notifyOrderCancelled(this.notifications, context))
      .catch(() => {});

    return { orderId: order.id, status: 'CANCELLED' };
  }

  async refundOrder(orderId: string, adminId?: string) {
    const order = await this.prisma.sparePartOrder.findUnique({
      where: { id: orderId },
    });

    if (!order || order.deletedAt) {
      throw new NotFoundException(`Spare part order ${orderId} not found`);
    }

    if (order.status === 'REFUNDED') {
      return { orderId: order.id, status: 'REFUNDED' };
    }

    // Cancelled, but money was taken: waiting for this refund (OWED_PARTS_REFUND). It holds no stock.
    const owed = order.status === 'CANCELLED' && !!order.gatewayPaymentId;
    if (order.status !== 'PAID' && !owed) {
      throw new ConflictException(
        `Cannot refund an order in ${order.status} status`,
      );
    }

    if (!order.gatewayPaymentId) {
      throw new ConflictException('Order has no captured payment to refund');
    }

    // Claim the transition first so concurrent admin actions cannot issue two
    // gateway refunds. Reverted below if the gateway call fails.
    // Audit #16: the claim also pins the fulfilment state read above, so the restock decision
    // below matches the row refunded (a part shipped in between makes this a 409, not an oversell).
    const claimed = await this.prisma.sparePartOrder.updateMany({
      where: { id: order.id, status: order.status, fulfillmentStatus: order.fulfillmentStatus },
      data: { status: 'REFUNDED', refundedAt: new Date() },
    });

    if (claimed.count === 0) {
      const now = await this.prisma.sparePartOrder.findUnique({ where: { id: order.id }, select: { status: true } });
      // Still PAID: the dealer moved it at the same moment. Worth a retry, unlike a refunded/cancelled order.
      throw new ConflictException(
        now?.status === 'PAID' ? 'This order just changed. Refresh and try again.' : 'Order is no longer refundable',
      );
    }

    const amountInPaise = Math.round(Number(order.totalAmount) * 100);
    let refund: { refundId: string | null } | null | undefined;
    let asked = false;
    try {
      refund = await this.gateway.findRefund?.(order.gatewayPaymentId, amountInPaise);
      if (!refund) {
        asked = true;
        refund = await this.gateway.refundPayment({
          paymentId: order.gatewayPaymentId,
          amountInPaise,
          notes: { orderId: order.id, reason: 'admin_refund' },
        });
      }
    } catch (error) {
      // A timeout can come AFTER Razorpay made the refund: undo only when Razorpay has none. If it can't
      // be asked, the order stays REFUNDED and checkUnconfirmedRefunds asks again later.
      refund = asked
        ? await this.gateway.findRefund?.(order.gatewayPaymentId, amountInPaise).catch(() => ({ refundId: null }))
        : null;
      if (!refund) {
        await this.prisma.sparePartOrder.updateMany({
          where: { id: order.id, status: 'REFUNDED' },
          data: { status: order.status, refundedAt: null },
        });
        throw error;
      }
      this.logger.warn(`Refund for order ${order.id} errored (${(error as Error).message}) but may exist: ${refund.refundId ?? 'unknown'}`);
    }

    // Audit #26: the refund is attributable in /admin/activity-logs. The money has moved, so a failed
    // write is logged (with the refund id) instead of failing the request.
    await this.prisma.auditLog
      .create({
        data: {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'payment.spare_order_refund',
          entityType: 'SparePartOrder',
          entityId: order.id,
          newValues: { refundId: refund.refundId, amount: amountInPaise / 100 },
        },
      })
      .catch((error: Error) =>
        this.logger.error(`Refund ${refund.refundId} for order ${order.id} done but its audit row failed: ${error.message}`),
      );

    try {
      if (!owed) await restockRefundedOrder(this.prisma, order);
    } catch (error) {
      this.logger.error(
        `Refund ${refund.refundId} succeeded but stock restore failed: ${(error as Error).message}`,
      );
    }

    // No refund id: Razorpay could not be asked, so don't tell the customer it is done.
    if (refund.refundId) {
      void this.notificationContext(order)
        .then((context) => notifyOrderRefunded(this.notifications, context))
        .catch(() => {});
    }

    return {
      orderId: order.id,
      status: 'REFUNDED',
      refundId: refund.refundId,
    };
  }

  async updateFulfillment(
    orderId: string,
    user: { role: string; providerProfileId?: string | null },
    dto: UpdateFulfillmentDto,
  ) {
    const order = await this.prisma.sparePartOrder.findUnique({
      where: { id: orderId },
      include: {
        customer: { select: { userId: true } },
        sparePart: { select: { name: true } },
      },
    });

    if (!order || order.deletedAt) {
      throw new NotFoundException(`Spare part order ${orderId} not found`);
    }

    const isAdmin = user.role === 'ADMIN';
    const isDealer =
      !!user.providerProfileId && order.providerId === user.providerProfileId;
    if (!isAdmin && !isDealer) {
      throw new ForbiddenException('You do not have access to this order');
    }
    if (!isAdmin) {
      await assertProviderNotSuspended(this.prisma, order.providerId);
    }

    if (order.status !== 'PAID') {
      throw new BadRequestException(
        'Only paid orders can move through fulfillment.',
      );
    }

    const current = order.fulfillmentStatus as FulfillmentState;
    if (!canTransitionFulfillment(current, dto.status)) {
      throw new BadRequestException(
        `Cannot move a ${current.toLowerCase()} order to ${dto.status.toLowerCase()}.`,
      );
    }

    const now = new Date();
    const data: Record<string, unknown> = {
      fulfillmentStatus: dto.status,
      dealerNotes: dto.dealerNotes,
    };
    if (dto.carrierName) data.carrierName = dto.carrierName;
    if (dto.trackingNumber) data.trackingNumber = dto.trackingNumber;
    if (dto.status === 'SHIPPED') data.shippedAt = now;
    if (dto.status === 'DELIVERED') data.deliveredAt = now;

    // Audit #16: compare-and-set on the state checked above, so two quick updates (or an update
    // racing a refund) can't move SHIPPED back to READY or ship a refunded order.
    const saved = await this.prisma.sparePartOrder.updateMany({
      where: { id: order.id, status: 'PAID', fulfillmentStatus: order.fulfillmentStatus },
      data,
    });
    if (saved.count === 0) {
      throw new ConflictException('This order just changed. Refresh and try again.');
    }
    const updated = await this.prisma.sparePartOrder.findUniqueOrThrow({ where: { id: order.id } });

    this.notifications
      .sendPushNotification({
        userId: order.customer.userId,
        title: `Order ${dto.status.toLowerCase()}`,
        body: `${order.sparePart.name} is now ${dto.status.toLowerCase()}.`,
        data: {
          type: 'SPARE_PART_ORDER_FULFILLMENT',
          orderId: order.id,
          fulfillmentStatus: dto.status,
        },
      })
      .catch(() => {});

    return {
      orderId: updated.id,
      status: updated.status,
      fulfillmentStatus: updated.fulfillmentStatus,
      carrierName: updated.carrierName,
      trackingNumber: updated.trackingNumber,
      shippedAt: updated.shippedAt,
      deliveredAt: updated.deliveredAt,
      dealerNotes: updated.dealerNotes,
    };
  }

  /** The customer's orders, newest first, a page at a time (same paging as the dealer list). */
  async findMyOrders(customerId: string, params: { cursor?: string; limit?: number } = {}) {
    const boundedLimit = Math.min(50, Math.max(1, params.limit || 20));
    const cursorTuple = params.cursor ? decodeCursor(params.cursor) : null;
    const items = await this.prisma.sparePartOrder.findMany({
      where: { customerId, deletedAt: null, ...buildCursorWhere(cursorTuple) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: boundedLimit,
      select: {
        ref: true,
        id: true,
        quantity: true,
        unitPrice: true,
        totalAmount: true,
        currency: true,
        status: true,
        fulfillmentStatus: true,
        carrierName: true,
        trackingNumber: true,
        shippedAt: true,
        deliveredAt: true,
        paidAt: true,
        createdAt: true,
        sparePart: {
          select: { id: true, name: true, partNumber: true, imageUrl: true },
        },
      },
    });
    return {
      items,
      nextCursor: nextPageCursor(items, boundedLimit),
    };
  }

  async findDealerOrders(
    providerId: string,
    params: {
      status?: string;
      fulfillmentStatus?: string;
      needsAction?: boolean;
      cursor?: string;
      limit?: number;
    },
  ) {
    const boundedLimit = Math.min(50, Math.max(1, params.limit || 20));
    const cursorTuple = params.cursor ? decodeCursor(params.cursor) : null;
    const where: any = {
      providerId,
      deletedAt: null,
      ...buildCursorWhere(cursorTuple),
    };

    if (params.status) {
      where.status = params.status;
    }
    if (params.fulfillmentStatus) {
      where.fulfillmentStatus = params.fulfillmentStatus;
    }
    if (params.needsAction) {
      // Paid and not finished, however old: the dealer's to-do list.
      where.status = 'PAID';
      where.fulfillmentStatus = { notIn: ['DELIVERED', 'CANCELLED'] };
    }

    const items = await this.prisma.sparePartOrder.findMany({
      where,
      take: boundedLimit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        ref: true,
        id: true,
        quantity: true,
        unitPrice: true,
        totalAmount: true,
        currency: true,
        status: true,
        fulfillmentStatus: true,
        paidAt: true,
        createdAt: true,
        shippingName: true,
        shippingAddress: true,
        shippingCity: true,
        shippingPincode: true,
        carrierName: true,
        trackingNumber: true,
        shippedAt: true,
        deliveredAt: true,
        sparePart: {
          select: { id: true, name: true, partNumber: true, imageUrl: true },
        },
        customer: {
          select: { firstName: true, lastName: true },
        },
      },
    });

    // H2: a suspended dealer keeps the order list (to cancel and refund), not the buyer's details.
    const suspended = await isProviderSuspended(this.prisma, providerId);
    return {
      items: suspended ? items.map(redactOrderForSuspendedDealer) : items,
      nextCursor: nextPageCursor(items, boundedLimit),
    };
  }

  async findOrderDetail(
    orderId: string,
    user: { role: string; customerProfileId?: string | null; providerProfileId?: string | null },
  ) {
    const order = await this.prisma.sparePartOrder.findUnique({
      where: { id: orderId },
      select: {
        ref: true,
        id: true,
        quantity: true,
        unitPrice: true,
        totalAmount: true,
        currency: true,
        status: true,
        fulfillmentStatus: true,
        shippingName: true,
        shippingPhone: true,
        shippingAddress: true,
        shippingCity: true,
        shippingPincode: true,
        carrierName: true,
        trackingNumber: true,
        dealerNotes: true,
        shippedAt: true,
        deliveredAt: true,
        refundedAt: true,
        gatewayOrderId: true,
        gatewayPaymentId: true,
        paidAt: true,
        createdAt: true,
        deletedAt: true,
        customerId: true,
        providerId: true,
        sparePart: {
          select: { id: true, name: true, partNumber: true, imageUrl: true },
        },
        customer: {
          select: {
            firstName: true,
            lastName: true,
            // Admin-only contact fields; stripped for customer/dealer views below
            user: { select: { email: true, phone: true } },
          },
        },
        provider: {
          select: {
            businessName: true,
            verificationStatus: true,
            avgRating: true,
            completedJobs: true,
            isAvailable: true,
          },
        },
      },
    });

    if (!order || order.deletedAt) {
      throw new NotFoundException(`Spare part order ${orderId} not found`);
    }

    const isAdmin = user.role === 'ADMIN';
    const isCustomer =
      !!user.customerProfileId && order.customerId === user.customerProfileId;
    const isDealer =
      !!user.providerProfileId && order.providerId === user.providerProfileId;

    if (!isAdmin && !isCustomer && !isDealer) {
      throw new ForbiddenException('You do not have access to this order');
    }

    if (isDealer) {
      // Dealer sees the part, itself, and customer names only
      const dealerView: Record<string, unknown> & { customer?: unknown } = { ...order };
      // remove fields the dealer must not see
      const hidden: Array<keyof typeof order> = [
        'customerId',
        'providerId',
        'gatewayOrderId',
        'gatewayPaymentId',
        'provider',
        'providerId2',
      ] as Array<keyof typeof order>;
      for (const h of hidden) {
        delete dealerView[h];
      }
      (dealerView as Record<string, unknown>).customer = {
        firstName: order.customer.firstName,
      };
      const sellerView = {
        ...dealerView,
        // The app picks the seller or buyer screen from this, not from the role (BOTH accounts are both).
        viewer: 'seller' as const,
        customer: {
          firstName: order.customer.firstName,
          lastName: order.customer.lastName,
        },
      };
      return (await isProviderSuspended(this.prisma, order.providerId))
        ? redactOrderForSuspendedDealer(sellerView)
        : sellerView;
    }

    if (isCustomer && !isAdmin) {
      // Customer: provider masked to business name + badge, no gateway internals
      const {
        gatewayOrderId: _go,
        gatewayPaymentId: _gp,
        customerId: _c,
        providerId: _p,
        ...customerView
      } = order;
      // Customer must never see their own contact details mirrored
      // from the provider/ops context beyond names
      return {
        ...customerView,
        viewer: 'buyer' as const,
        /** Cancelled after paying: Weyro still has to send the money back. */
        refundWaiting: order.status === 'CANCELLED' && !!order.gatewayPaymentId,
        customer: {
          firstName: order.customer.firstName,
          lastName: order.customer.lastName,
        },
        provider: {
          businessName: order.provider.businessName,
          badge: computeProviderBadge({
            verificationStatus: order.provider.verificationStatus,
            avgRating: order.provider.avgRating,
            completedJobs: order.provider.completedJobs,
            isAvailable: order.provider.isAvailable,
          }),
        },
      };
    }

    return order;
  }
}
