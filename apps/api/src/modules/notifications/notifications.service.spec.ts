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
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'user-1' }) },
      notification: {
        create: jest.fn(),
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

    it('an outbox retry reuses the same notification row (id = outbox event id)', async () => {
      mockPrisma.notification.upsert.mockResolvedValue({ id: 'evt-1' });
      await service.deliverOutboxRow({ id: 'evt-1', type: 'push.user', channel: 'expo-push', payload: { userId: 'user-1', title: 'T', body: 'B' } });
      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
      expect(mockPrisma.notification.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'evt-1' }, update: {} }),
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
