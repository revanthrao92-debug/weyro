import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { Expo, ExpoPushMessage } from 'expo-server-sdk';
import { OutboxDeliverer } from './outbox.service';
import { RegisterPushTokenDto } from './dto/notifications.dto';
import {
  buildCursorWhere,
  decodeCursor,
  encodeCursor,
} from '../../common/utils/cursor';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly expo = new Expo();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * STEP 5 outbox deliverer: a claimed batch becomes in-app notifications + pushes, in one query per
   * step (active recipients, rows, tokens) and one push request per 100 messages. Every write comes
   * before any push, so a failure here (the outbox retries the batch) sends nothing twice. Delivery
   * stays at-least-once: if marking the batch sent fails after the pushes, they go again later.
   */
  public deliverOutboxBatch: OutboxDeliverer = async (events) => {
    // In-app rows require a user; an event without one has nothing to deliver.
    // Fields are checked one by one: a single malformed payload must not fail (or drop) the batch.
    const rows = events.flatMap((event) => {
      const p = (event.payload ?? {}) as Record<string, unknown>;
      if (typeof p.userId !== 'string' || !p.userId) return [];
      const isObject = typeof p.data === 'object' && p.data !== null && !Array.isArray(p.data);
      return [{
        id: event.id,
        userId: p.userId,
        title: typeof p.title === 'string' ? p.title : 'Weyro',
        body: typeof p.body === 'string' ? p.body : '',
        data: (isObject ? p.data : {}) as Prisma.InputJsonObject,
      }];
    });
    if (rows.length === 0) return;
    // Deleted or deactivated accounts get nothing (and a removed user would fail the insert forever).
    const active = new Set(
      (
        await this.prisma.user.findMany({
          where: { id: { in: [...new Set(rows.map((r) => r.userId))] }, deletedAt: null, isActive: true },
          select: { id: true },
        })
      ).map((u) => u.id),
    );
    const live = rows.filter((r) => active.has(r.userId));
    if (live.length === 0) return;
    // The outbox id doubles as the notification id, so a retried event never shows twice.
    await this.prisma.notification.createMany({ data: live, skipDuplicates: true });
    const tokens = await this.prisma.pushToken.findMany({
      where: { userId: { in: [...active] } },
      select: { userId: true, token: true },
    });
    const byUser = new Map<string, string[]>();
    for (const t of tokens) {
      if (Expo.isExpoPushToken(t.token)) byUser.set(t.userId, [...(byUser.get(t.userId) ?? []), t.token]);
    }
    await this.dispatch(
      live.flatMap((r) =>
        (byUser.get(r.userId) ?? []).map((to) => ({ to, sound: 'default' as const, title: r.title, body: r.body, data: r.data })),
      ),
    );
  };

  async registerPushToken(userId: string, dto: RegisterPushTokenDto, familyId?: string) {
    if (!Expo.isExpoPushToken(dto.token)) {
      // Never log the raw token (it is a delivery credential).
      const raw = String(dto.token ?? '');
      this.logger.warn(`Invalid Expo push token received (len=${raw.length})`);
      return { status: 'ignored', reason: 'invalid_format' };
    }

    // A push token belongs to the DEVICE, not a person (Firebase/Expo guidance): whoever is signed
    // in on that device owns it now. A shared or resold phone moves to the new account instead of
    // leaking the old one's notifications (lifecycle audit #8; this replaces the old "first owner
    // keeps it" rule). Only the device knows its token. Trade-off, chosen on purpose (review
    // 2026-12-19): someone who obtains a token can move it away from its device, which stops that
    // device's pushes; the old rule leaked a previous account's pushes on every shared or resold
    // phone, the common case. One atomic upsert on the unique token.
    // `familyId` ties it to this login, so ending the login deletes it (audit #1).
    const tokenRecord = await this.prisma.pushToken.upsert({
      where: { token: dto.token },
      update: { userId, familyId: familyId ?? null, deviceOs: dto.deviceOs, deletedAt: null, updatedAt: new Date() },
      create: { userId, familyId: familyId ?? null, token: dto.token, deviceOs: dto.deviceOs },
    });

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
    userId: string;
    title: string;
    body: string;
    data?: any;
  }) {
    const { userId, title, body, data } = params;

    // Deleted or deactivated accounts get nothing (and a removed user would fail the insert forever).
    const recipient = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!recipient) {
      return { notification: null, sentPushCount: 0 };
    }

    // 1. Save in-app notification in database
    const notification = await this.prisma.notification.create({
      data: { userId, title, body, data: data || {} },
    });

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

    await this.dispatch(messages);

    return { notification, sentPushCount: validTokens.length };
  }

  /** Sends pushes in Expo's chunks (100 a request); drops tokens Expo says are no longer registered. */
  private async dispatch(messages: ExpoPushMessage[]): Promise<void> {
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
