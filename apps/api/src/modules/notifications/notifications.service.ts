import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Expo, ExpoPushMessage } from 'expo-server-sdk';
import { OutboxDeliverer } from './outbox.service';
import { RegisterPushTokenDto } from './dto/notifications.dto';
import {
  buildCursorWhere,
  decodeCursor,
  encodeCursor,
} from '../../common/utils/cursor';

/** Mask a push token for safe log lines (Expo tokens are ~40+ chars). */
function maskToken(token: string): string {
  if (token.length <= 8) return '****';
  return `${token.slice(0, 4)}****${token.slice(-4)}`;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly expo = new Expo();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * STEP 5 outbox deliverer: an outbox row becomes an in-app notification
   * + push fan-out through the standard (validation-safe) pipeline.
   */
  public deliverOutboxRow: OutboxDeliverer = (event) => {
    const payload = event.payload as {
      userId?: string;
      title?: string;
      body?: string;
      data?: Record<string, unknown>;
    };
    if (!payload?.userId) {
      // In-app rows require a user; nothing plausible to deliver
      return Promise.resolve();
    }
    return this.sendPushNotification({
      // The outbox id doubles as the notification id, so a retried event never shows twice.
      id: event.id,
      userId: payload.userId,
      title: payload.title ?? 'Weyro',
      body: payload.body ?? '',
      data: payload.data,
    }) as unknown as Promise<void>;
  };

  async registerPushToken(userId: string, dto: RegisterPushTokenDto) {
    if (!Expo.isExpoPushToken(dto.token)) {
      // Never log the raw token (it is a delivery credential).
      const raw = String(dto.token ?? '');
      this.logger.warn(`Invalid Expo push token received (len=${raw.length})`);
      return { status: 'ignored', reason: 'invalid_format' };
    }

    // H4: a push token is a delivery credential, so one user can never take over another user's
    // binding. Both steps below only ever touch this user's row, and the unique index on token
    // decides a race: a check-then-upsert would let two users both pass the check and the last
    // write reassign the device.
    const refreshed = await this.prisma.pushToken.updateMany({
      where: { token: dto.token, userId },
      data: { deviceOs: dto.deviceOs, updatedAt: new Date() },
    });
    let tokenRecord;
    if (refreshed.count === 0) {
      try {
        tokenRecord = await this.prisma.pushToken.create({
          data: { userId, token: dto.token, deviceOs: dto.deviceOs },
        });
      } catch (error: any) {
        if (error?.code !== 'P2002') throw error;
        this.logger.warn(
          `Push token ${maskToken(dto.token)} already bound to another user — registration ignored (authUserId=${userId})`,
        );
        return { status: 'ignored', reason: 'owned_by_other' };
      }
    } else {
      tokenRecord = await this.prisma.pushToken.findUniqueOrThrow({ where: { token: dto.token } });
    }

    // Multi-device with a sane limit: keep this user's newest MAX_TOKENS_PER_USER tokens.
    const MAX_TOKENS_PER_USER = 5;
    const stale = await this.prisma.pushToken.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      skip: MAX_TOKENS_PER_USER,
      select: { token: true },
    });
    if (stale.length > 0) {
      await this.prisma.pushToken.deleteMany({
        where: { userId, token: { in: stale.map((t) => t.token) } },
      });
    }

    return tokenRecord;
  }

  async sendPushNotification(params: {
    /** Set by the outbox: a retry of the same event reuses the row instead of adding a copy. */
    id?: string;
    userId: string;
    title: string;
    body: string;
    data?: any;
  }) {
    const { id, userId, title, body, data } = params;

    // Deleted or deactivated accounts get nothing (and a removed user would fail the insert forever).
    const recipient = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!recipient) {
      return { notification: null, sentPushCount: 0 };
    }

    // 1. Save in-app notification in database
    const row = { userId, title, body, data: data || {} };
    const notification = id
      ? await this.prisma.notification.upsert({ where: { id }, create: { id, ...row }, update: {} })
      : await this.prisma.notification.create({ data: row });

    // 2. Fetch user's registered push tokens
    const tokens = await this.prisma.pushToken.findMany({
      where: { userId },
    });

    if (tokens.length === 0) {
      return { notification, sentPushCount: 0 };
    }

    const validTokens = tokens.filter((t) => Expo.isExpoPushToken(t.token));
    if (validTokens.length === 0) {
      return { notification, sentPushCount: 0 };
    }

    const messages: ExpoPushMessage[] = validTokens.map((t) => ({
      to: t.token,
      sound: 'default',
      title,
      body,
      data: data || {},
    }));

    const chunks = this.expo.chunkPushNotifications(messages);
    for (const chunk of chunks) {
      try {
        const ticketChunk = await this.expo.sendPushNotificationsAsync(chunk);
        // A plain loop: an async forEach would leave the token purge unawaited (unhandled rejection).
        for (const [index, ticket] of ticketChunk.entries()) {
          if (ticket.status === 'error') {
            this.logger.error(
              `Error sending push notification: ${ticket.message}`,
            );
            if (
              ticket.details &&
              ticket.details.error === 'DeviceNotRegistered'
            ) {
              const invalidToken = chunk[index].to as string;
              this.logger.log(
                'Purging unregistered push token for this user',
              );
              await this.prisma.pushToken.deleteMany({
                where: { token: invalidToken },
              });
            }
          }
        }
      } catch (err: any) {
        this.logger.error(`Push dispatch error: ${err.message}`);
      }
    }

    return { notification, sentPushCount: validTokens.length };
  }

  async getUserNotifications(
    userId: string,
    cursor?: string,
    limit: number = 20,
  ) {
    const boundedLimit = Math.min(50, Math.max(1, limit));
    const cursorTuple = cursor ? decodeCursor(cursor) : null;

    const items = await this.prisma.notification.findMany({
      where: {
        ...buildCursorWhere(cursorTuple),
        userId,
        deletedAt: null,
      },
      take: boundedLimit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    return {
      items,
      nextCursor:
        items.length === boundedLimit
          ? encodeCursor({
              createdAt: items[items.length - 1].createdAt.toISOString(),
              id: items[items.length - 1].id,
            })
          : null,
    };
  }

  async getUnreadCount(userId: string) {
    const unreadCount = await this.prisma.notification.count({
      where: { userId, readAt: null, deletedAt: null },
    });
    return { unreadCount };
  }

  async markAllAsRead(userId: string) {
    const result = await this.prisma.notification.updateMany({
      where: { userId, readAt: null, deletedAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }

  async deletePushToken(userId: string, token: string) {
    const result = await this.prisma.pushToken.deleteMany({
      where: { userId, token },
    });
    return { deleted: result.count };
  }

  async markAsRead(userId: string, notificationId: string) {
    return this.prisma.notification.updateMany({
      where: { id: notificationId, userId, deletedAt: null },
      data: { readAt: new Date() },
    });
  }
}
