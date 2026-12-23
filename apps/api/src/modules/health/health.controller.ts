import { Controller, Get, ServiceUnavailableException, Optional } from '@nestjs/common';
import { CacheService } from '../../common/redis/cache.service';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { env } from '../../config/env.config';

@ApiTags('Health')
@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  @Public()
  @Get('health')
  @ApiOperation({ summary: 'Liveness probe' })
  getLiveness() {
    return {
      status: 'ok',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    };
  }

  @Public()
  @Get('health/redis')
  async getRedisHealth() {
    // Not configured is not down: staging runs one server without Redis by design (its lazy client
    // exists but never connects). Production always sets REDIS_URL (infra: more than one server).
    if (!env.REDIS_URL) return { status: 'not-configured', ok: true };
    // 503 when a configured Redis doesn't answer: monitors read the status code. ECS health uses /ready
    // only, so a Redis outage never takes a task out of service (the API keeps working without it).
    if (!this.cache || !(await this.cache.ping())) throw new ServiceUnavailableException({ status: 'down', ok: false });
    return { status: 'ok', ok: true };
  }

  @Public()
  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe' })
  async getReadiness() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return {
        status: 'ready',
        database: 'connected',
        timestamp: new Date().toISOString(),
      };
    } catch {
      throw new ServiceUnavailableException({
        status: 'error',
        database: 'unavailable',
      });
    }
  }
}
