import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller';
import { env } from '../../config/env.config';

describe('HealthController', () => {
  let controller: HealthController;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      $queryRaw: jest.fn(),
    };
    controller = new HealthController(mockPrisma);
  });

  describe('getLiveness', () => {
    it('returns status ok with uptime and timestamp', () => {
      const result = controller.getLiveness();
      expect(result.status).toBe('ok');
      expect(typeof result.uptime).toBe('number');
      expect(typeof result.timestamp).toBe('string');
    });
  });

  describe('getRedisHealth', () => {
    // Monitors read the status code. "Not configured" (staging runs one server without Redis, by
    // design) is not "down"; only a configured Redis that doesn't answer is a 503. ECS uses /ready.
    const realUrl = env.REDIS_URL;
    afterEach(() => {
      (env as { REDIS_URL?: string }).REDIS_URL = realUrl;
    });
    const withRedisUrl = (url: string | undefined) => {
      (env as { REDIS_URL?: string }).REDIS_URL = url;
    };

    it('answers 200 "not-configured" when no Redis is set up (even though the lazy client exists)', async () => {
      withRedisUrl(undefined);
      const lazy = new HealthController(mockPrisma, { ping: jest.fn().mockResolvedValue(false) } as any);
      await expect(lazy.getRedisHealth()).resolves.toEqual({ status: 'not-configured', ok: true });
    });

    it('answers 503 when a configured Redis does not answer', async () => {
      withRedisUrl('redis://cache:6379');
      const down = new HealthController(mockPrisma, { ping: jest.fn().mockResolvedValue(false) } as any);
      await expect(down.getRedisHealth()).rejects.toThrow(ServiceUnavailableException);
      await expect(controller.getRedisHealth()).rejects.toThrow(ServiceUnavailableException); // no client at all
    });

    it('answers ok when a configured Redis answers', async () => {
      withRedisUrl('redis://cache:6379');
      const up = new HealthController(mockPrisma, { ping: jest.fn().mockResolvedValue(true) } as any);
      await expect(up.getRedisHealth()).resolves.toEqual({ status: 'ok', ok: true });
    });
  });

  describe('getReadiness', () => {
    it('returns status ready when database query succeeds', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
      const result = await controller.getReadiness();
      expect(result.status).toBe('ready');
      expect(result.database).toBe('connected');
    });

    it('throws ServiceUnavailableException when database query fails', async () => {
      mockPrisma.$queryRaw.mockRejectedValue(new Error('Connection refused'));
      await expect(controller.getReadiness()).rejects.toThrow(
        ServiceUnavailableException,
      );
    });
  });
});
