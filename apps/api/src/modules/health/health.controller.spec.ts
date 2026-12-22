import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller';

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
    // Monitors read the status code: "down" must not answer 200. Only /ready drives ECS health.
    it('answers 503 when Redis does not answer', async () => {
      const down = new HealthController(mockPrisma, { ping: jest.fn().mockResolvedValue(false) } as any);
      await expect(down.getRedisHealth()).rejects.toThrow(ServiceUnavailableException);
    });

    it('answers 503 when no Redis is configured', async () => {
      await expect(controller.getRedisHealth()).rejects.toThrow(ServiceUnavailableException);
    });

    it('answers ok when Redis answers', async () => {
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
