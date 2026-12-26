const mockSendPushNotificationsAsync = jest.fn();
const mockChunkPushNotifications = jest.fn((messages: any[]) => [messages]);
const mockIsExpoPushToken = jest.fn(
  (token: string) =>
    typeof token === 'string' && token.startsWith('ExponentPushToken['),
);

jest.mock('expo-server-sdk', () => {
  class MockExpo {
    static isExpoPushToken = mockIsExpoPushToken;
    sendPushNotificationsAsync = mockSendPushNotificationsAsync;
    chunkPushNotifications = mockChunkPushNotifications;
  }
  return {
    Expo: MockExpo,
  };
});

import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  let service: NotificationsService;
  let mockPrisma: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma = {
      pushToken: {
        upsert: jest.fn(),
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
      },
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'user-1' }), findMany: jest.fn().mockResolvedValue([]) },
      notification: {
        create: jest.fn(),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
        upsert: jest.fn(),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
    };

    service = new NotificationsService(mockPrisma);
  });

  describe('registerPushToken', () => {
    it('ignores invalid expo push token strings', async () => {
      const result = await service.registerPushToken('user-1', {
        token: 'invalid-token-123',
        deviceOs: 'ios',
      });

      expect(result).toEqual({ status: 'ignored', reason: 'invalid_format' });
      expect(mockPrisma.pushToken.upsert).not.toHaveBeenCalled();
    });
  });

  describe('sendPushNotification', () => {
    it('skips deleted or deactivated accounts entirely', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(null);
      const result = await service.sendPushNotification({ userId: 'gone', title: 'T', body: 'B' });
      expect(result).toEqual({ notification: null, sentPushCount: 0 });
      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
      expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'gone', deletedAt: null, isActive: true } }),
      );
    });

    it('always creates an in-app notification in database', async () => {
      mockPrisma.notification.create.mockResolvedValue({
        id: 'notif-1',
        userId: 'user-1',
        title: 'Test',
        body: 'Message',
      });
      mockPrisma.pushToken.findMany.mockResolvedValue([]);

      const result = await service.sendPushNotification({
        userId: 'user-1',
        title: 'Test',
        body: 'Message',
      });

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: {
          userId: 'user-1',
          title: 'Test',
          body: 'Message',
          data: {},
        },
      });
      expect(result.sentPushCount).toBe(0);
    });

    it('sends push notification if user has registered expo push tokens', async () => {
      const validToken = 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]';
      mockPrisma.notification.create.mockResolvedValue({
        id: 'notif-1',
        userId: 'user-1',
        title: 'Test',
        body: 'Message',
      });
      mockPrisma.pushToken.findMany.mockResolvedValue([
        { token: validToken, deviceOs: 'ios' },
      ]);

      mockSendPushNotificationsAsync.mockResolvedValue([
        { status: 'ok', id: 'ticket-1' },
      ]);

      const result = await service.sendPushNotification({
        userId: 'user-1',
        title: 'Hello',
        body: 'World',
        data: { test: true },
      });

      expect(mockSendPushNotificationsAsync).toHaveBeenCalled();
      // Without a channel, Android files a push under "Miscellaneous" while the app is open.
      expect(mockSendPushNotificationsAsync.mock.calls[0][0]).toEqual([
        expect.objectContaining({ channelId: 'default' }),
      ]);
      expect(result.sentPushCount).toBe(1);
    });

    it('purges token when Expo returns DeviceNotRegistered error', async () => {
      const validToken = 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]';
      mockPrisma.notification.create.mockResolvedValue({ id: 'notif-1' });
      mockPrisma.pushToken.findMany.mockResolvedValue([
        { token: validToken, deviceOs: 'android' },
      ]);

      mockSendPushNotificationsAsync.mockResolvedValue([
        {
          status: 'error',
          message: 'Device not registered',
          details: { error: 'DeviceNotRegistered' },
        },
      ]);

      await service.sendPushNotification({
        userId: 'user-1',
        title: 'Hello',
        body: 'World',
      });

      expect(mockPrisma.pushToken.deleteMany).toHaveBeenCalledWith({
        where: { token: validToken },
      });
    });
  });

  describe('deliverOutboxBatch (outbox drain)', () => {
    const valid = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
    const ev = (id: string, payload: unknown) => ({ id, type: 'push.user', channel: 'expo-push', payload });
    const batch = [
      ev('e1', { userId: 'user-1', title: 'Quote received', body: 'Open Weyro', data: { requestId: 'r1' } }),
      ev('e2', { userId: 'user-2', title: 'T2', body: 'B2' }), // deactivated account
      ev('e3', { userId: 'user-1', title: 'Job started', body: 'B3' }),
      ev('e4', { title: 'no user' }),
    ];

    it('does the whole batch in one query per step and pushes only to active accounts', async () => {
      mockPrisma.user.findMany.mockResolvedValue([{ id: 'user-1' }]);
      mockPrisma.pushToken.findMany.mockResolvedValue([
        { userId: 'user-1', token: valid },
        { userId: 'user-1', token: 'not-an-expo-token' },
      ]);
      mockSendPushNotificationsAsync.mockResolvedValue([{ status: 'ok' }, { status: 'ok' }]);

      await service.deliverOutboxBatch(batch);

      expect(mockPrisma.user.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { in: ['user-1', 'user-2'] }, deletedAt: null, isActive: true } }),
      );
      // The outbox id doubles as the notification id: a retried batch never shows a row twice.
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          { id: 'e1', userId: 'user-1', title: 'Quote received', body: 'Open Weyro', data: { requestId: 'r1' } },
          { id: 'e3', userId: 'user-1', title: 'Job started', body: 'B3', data: {} },
        ],
        skipDuplicates: true,
      });
      expect(mockPrisma.pushToken.findMany).toHaveBeenCalledTimes(1);
      expect(mockSendPushNotificationsAsync).toHaveBeenCalledTimes(1);
      expect(mockSendPushNotificationsAsync.mock.calls[0][0]).toEqual([
        expect.objectContaining({ to: valid, title: 'Quote received', data: { requestId: 'r1' } }),
        expect.objectContaining({ to: valid, title: 'Job started' }),
      ]);
    });

    it('one malformed payload cannot break the batch: odd title/body/data fall back to safe values', async () => {
      mockPrisma.user.findMany.mockResolvedValue([{ id: 'user-1' }]);
      await service.deliverOutboxBatch([
        ev('bad', { userId: 'user-1', title: 42, body: { x: 1 }, data: 'not-an-object' }),
        ev('ok', { userId: 'user-1', title: 'T', body: 'B', data: ['list'] }),
      ]);
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          { id: 'bad', userId: 'user-1', title: 'Weyro', body: '', data: {} },
          { id: 'ok', userId: 'user-1', title: 'T', body: 'B', data: {} },
        ],
        skipDuplicates: true,
      });
    });

    it('sends nothing when a database step fails, so retrying the batch cannot double-push', async () => {
      mockPrisma.user.findMany.mockResolvedValue([{ id: 'user-1' }]);
      mockPrisma.notification.createMany.mockRejectedValue(new Error('db down'));
      await expect(service.deliverOutboxBatch(batch)).rejects.toThrow('db down');
      expect(mockSendPushNotificationsAsync).not.toHaveBeenCalled();
    });
  });

  describe('getUserNotifications', () => {
    it('returns cursor-paginated notifications', async () => {
      const now = new Date().toISOString();
      mockPrisma.notification.findMany.mockResolvedValue([
        { id: 'notif-1', title: 'N1', createdAt: new Date(now) },
        { id: 'notif-2', title: 'N2', createdAt: new Date(now) },
      ]);

      const result = await service.getUserNotifications('user-1', undefined, 2);

      expect(result.items).toHaveLength(2);
      expect(result.nextCursor).toBe(
        Buffer.from(JSON.stringify({ createdAt: now, id: 'notif-2' })).toString('base64url'),
      );
    });
  });

  describe('markAsRead', () => {
    it('updates readAt timestamp for user notifications', async () => {
      mockPrisma.notification.updateMany.mockResolvedValue({ count: 1 });

      await service.markAsRead('user-1', 'notif-1');

      expect(mockPrisma.notification.updateMany).toHaveBeenCalledWith({
        where: { id: 'notif-1', userId: 'user-1', deletedAt: null },
        data: { readAt: expect.any(Date) },
      });
    });
  });
});
