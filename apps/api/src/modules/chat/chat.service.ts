import { assertSameWorld } from '../../common/safety/demo';
import { assertNotBlockedInTx } from '../../common/safety/blocks';
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { assertProviderNotSuspended, isProviderSuspended } from '../../common/guards/verified-provider.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { assertOwnedMediaKeys, MEDIA_FOLDERS_BY_USE } from '../../common/media/media-key';
import { CreateThreadDto } from './dto/chat.dto';
import {
  buildCursorWhere,
  decodeCursor,
  encodeCursor,
} from '../../common/utils/cursor';
import {
  toPublicCustomer,
  toPublicProvider,
} from '../../common/serializers/public-provider';

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async getOrCreateThread(user: AuthUserPayload, dto: CreateThreadDto) {
    if (!user.customerProfileId) {
      throw new ForbiddenException(
        'Customer profile required to initiate chat thread',
      );
    }
    const customerId = user.customerProfileId;

    const provider = await this.prisma.providerProfile.findUnique({
      where: { id: dto.providerId },
      select: { id: true, userId: true },
    });

    if (!provider) {
      throw new NotFoundException('Provider not found');
    }

    if (provider.userId === user.sub) {
      throw new ForbiddenException('You cannot start a chat with yourself');
    }
    // Audit #21: demo and real accounts never chat.
    await assertSameWorld(this.prisma, user.sub, provider.userId, 'This business');

    if (dto.requestId) {
      const request = await this.prisma.serviceRequest.findUnique({
        where: { id: dto.requestId },
        select: { customerId: true },
      });

      if (!request) {
        throw new NotFoundException('Service request not found');
      }

      if (request.customerId !== customerId) {
        throw new ForbiddenException(
          'You can only attach your own service requests to a chat',
        );
      }
    }

    const include = { customer: true, provider: true, request: true } as const;
    const requestId = dto.requestId || null;
    const thread = await this.prisma.$transaction(async (tx) => {
      // Apple 1.2: no chat with someone blocked either way (checked here so a block being saved is seen).
      await assertNotBlockedInTx(tx, user.sub, provider.userId);
      // The unique index can't stop duplicates when requestId is empty (Postgres treats NULLs as
      // all different), so two quick taps could open two chats. A per-pair lock makes the second
      // caller wait and then find the first one's thread.
      const pair = `thread:${customerId}:${dto.providerId}:${requestId ?? ''}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${pair}))`;
      const existing = await tx.thread.findFirst({
        where: { customerId, providerId: dto.providerId, requestId },
        include,
      });
      return (
        existing ??
        tx.thread.create({
          data: { customerId, providerId: dto.providerId, requestId },
          include,
        })
      );
    });

    return this.shapeThread(thread);
  }

  /** Never expose the other party's phone/address/KYC through chat. */
  private shapeThread(thread: any) {
    const { customer, provider, ...rest } = thread;
    return {
      ...rest,
      customer: customer ? toPublicCustomer(customer) : null,
      provider: provider ? toPublicProvider(provider) : null,
    };
  }

  async getUserThreads(
    user: AuthUserPayload,
    cursor?: string,
    limit: number = 20,
  ) {
    const boundedLimit = Math.min(50, Math.max(1, limit));
    const where: any = { deletedAt: null };
    const cursorTuple = cursor ? decodeCursor(cursor) : null;

    // H2: a suspended business no longer sees its customer conversations.
    const suspended = user.role !== 'ADMIN' && (await isProviderSuspended(this.prisma, user.providerProfileId));

    if (user.role === 'ADMIN') {
      // admin sees all
    } else if (user.customerProfileId && user.role === 'CUSTOMER') {
      where.customerId = user.customerProfileId;
    } else if (user.providerProfileId && user.role === 'PROVIDER') {
      where.providerId = suspended ? 'none' : user.providerProfileId;
    } else if (user.role === 'BOTH') {
      where.OR = [
        user.customerProfileId
          ? { customerId: user.customerProfileId }
          : undefined,
        user.providerProfileId && !suspended
          ? { providerId: user.providerProfileId }
          : undefined,
      ].filter(Boolean);
    } else {
      where.id = 'none';
    }

    // Apple 1.2: conversations with people this user blocked disappear from their list.
    const blocked = (
      await this.prisma.userBlock.findMany({ where: { blockerId: user.sub }, select: { blockedId: true } })
    ).map((b) => b.blockedId);
    if (blocked.length) {
      where.NOT = [{ customer: { userId: { in: blocked } } }, { provider: { userId: { in: blocked } } }];
    }

    // Newest conversation activity first, like any messaging app (paged on lastMessageAt).
    const items = await this.prisma.thread.findMany({
      where: {
        ...buildCursorWhere<{ lastMessageAt: Date; id: string; createdAt: Date }>(cursorTuple, 'lastMessageAt'),
        ...where,
      },
      take: boundedLimit,
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      include: {
        customer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            avatarUrl: true,
          },
        },
        provider: {
          select: { id: true, businessName: true, providerType: true, description: true, serviceRadiusKm: true, verificationStatus: true, avgRating: true, totalReviews: true, completedJobs: true, isAvailable: true },
        },
        request: {
          select: { id: true, title: true, status: true },
        },
        messages: {
          take: 1,
          orderBy: { createdAt: 'desc' },
        },
        _count: {
          select: {
            messages: {
              where: {
                readAt: null,
                deletedAt: null,
                senderId: { not: user.sub },
              },
            },
          },
        },
      },
    });

    return {
      items: items.map((item) => {
        const { _count, messages, ...thread } = item;
        const last = messages[0];
        return {
          ...this.shapeThread(thread),
          // The app shows this as the preview line (it used to get only a messages array).
          lastMessage: last?.content ?? null,
          lastMessageAt: (last?.createdAt ?? thread.lastMessageAt).toISOString(),
          unreadCount: _count.messages,
        };
      }),
      nextCursor:
        items.length === boundedLimit
          ? encodeCursor({
              createdAt: items[items.length - 1].lastMessageAt.toISOString(),
              id: items[items.length - 1].id,
            })
          : null,
    };
  }

  async getUnreadCount(user: AuthUserPayload) {
    const where: any = {
      readAt: null,
      deletedAt: null,
      senderId: { not: user.sub },
    };

    if (user.role === 'ADMIN') {
      // admin sees all
    } else if (user.role === 'BOTH') {
      where.thread = {
        OR: [
          user.customerProfileId
            ? { customerId: user.customerProfileId }
            : undefined,
          user.providerProfileId
            ? { providerId: user.providerProfileId }
            : undefined,
        ].filter(Boolean),
      };
    } else if (user.customerProfileId) {
      where.thread = { customerId: user.customerProfileId };
    } else if (user.providerProfileId) {
      where.thread = { providerId: user.providerProfileId };
    } else {
      return { unreadCount: 0 };
    }

    const unreadCount = await this.prisma.message.count({ where });
    return { unreadCount };
  }

  async verifyParticipant(threadId: string, user: AuthUserPayload) {
    const thread = await this.prisma.thread.findFirst({
      where: { id: threadId, deletedAt: null },
      include: {
        customer: {
          select: { id: true, userId: true, firstName: true, lastName: true },
        },
        provider: { select: { id: true, userId: true, businessName: true } },
      },
    });

    if (!thread) {
      throw new NotFoundException(`Thread ${threadId} not found`);
    }

    const isCustomer =
      user.customerProfileId && thread.customerId === user.customerProfileId;
    const isProvider =
      user.providerProfileId && thread.providerId === user.providerProfileId;
    const isAdmin = user.role === 'ADMIN';

    if (!isCustomer && !isProvider && !isAdmin) {
      throw new ForbiddenException(
        'You are not a participant in this chat thread',
      );
    }

    return thread;
  }

  async getThreadMessages(
    threadId: string,
    user: AuthUserPayload,
    cursor?: string,
    limit: number = 30,
  ) {
    const thread = await this.verifyParticipant(threadId, user);
    const isCustomerSide = !!user.customerProfileId && thread.customerId === user.customerProfileId;
    if (user.role !== 'ADMIN' && !isCustomerSide) {
      await assertProviderNotSuspended(this.prisma, thread.providerId); // H2
    }
    const boundedLimit = Math.min(50, Math.max(1, limit));

    const items = await this.prisma.message.findMany({
      where: { threadId, deletedAt: null },
      take: boundedLimit,
      skip: cursor ? 1 : 0,
      cursor: cursor ? { id: cursor } : undefined,
      orderBy: { createdAt: 'desc' },
    });

    return {
      items: items.reverse(), // chronological order
      nextCursor: items.length === boundedLimit ? items[0].id : null,
    };
  }

  async sendMessage(
    threadId: string,
    user: AuthUserPayload,
    content: string,
    mediaUrls: string[] = [],
  ) {
    const thread = await this.verifyParticipant(threadId, user);
    // H4: attachments must be finalized uploads owned by the sender.
    const attachmentKeys = await assertOwnedMediaKeys(
      this.prisma,
      user.sub,
      mediaUrls,
      MEDIA_FOLDERS_BY_USE.chat,
    );

    const senderRole: 'CUSTOMER' | 'PROVIDER' | 'ADMIN' =
      user.sub === thread.customer.userId
        ? 'CUSTOMER'
        : user.sub === thread.provider.userId
          ? 'PROVIDER'
          : 'ADMIN';
    if (senderRole === 'PROVIDER') {
      await assertProviderNotSuspended(this.prisma, thread.providerId);
    }

    const message = await this.prisma.$transaction(async (tx) => {
      // Apple 1.2: a block stops all messages, both ways (audit #21: inside the write, see blocks.ts).
      await assertNotBlockedInTx(tx, thread.customer.userId, thread.provider.userId);
      const msg = await tx.message.create({
        data: {
          threadId,
          senderId: user.sub,
          senderRole,
          content,
          mediaUrls: attachmentKeys,
        },
      });

      await tx.thread.update({
        where: { id: threadId },
        data: { lastMessageAt: new Date() },
      });

      return msg;
    });

    // Notify the other participant via push notification
    const recipientUserId =
      user.sub === thread.customer.userId
        ? thread.provider.userId
        : thread.customer.userId;

    // Audit #23: a suspended business sees no customer details, lock-screen alerts included.
    const senderName =
      user.sub === thread.customer.userId
        ? (await isProviderSuspended(this.prisma, thread.providerId))
          ? 'a customer'
          : `${thread.customer.firstName} ${thread.customer.lastName}`
        : thread.provider.businessName;

    this.notifications
      .sendPushNotification({
        userId: recipientUserId,
        title: `New message from ${senderName}`,
        // M24: never the message text. Push bodies pass through Expo/FCM/APNs and sit on lock screens;
        // chats often carry phone numbers and addresses. The app shows the text once opened.
        body: 'Open Weyro to read it.',
        data: { threadId, messageId: message.id, type: 'chat_message' },
      })
      .catch(() => {});

    return message;
  }

  async markMessagesRead(
    threadId: string,
    user: AuthUserPayload,
    messageIds?: string[],
  ) {
    await this.verifyParticipant(threadId, user);

    const where: any = {
      threadId,
      senderId: { not: user.sub },
      readAt: null,
    };

    if (messageIds && messageIds.length > 0) {
      where.id = { in: messageIds };
    }

    return this.prisma.message.updateMany({
      where,
      data: { readAt: new Date() },
    });
  }
}
