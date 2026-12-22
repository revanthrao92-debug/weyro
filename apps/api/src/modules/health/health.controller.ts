import { Controller, Get, ServiceUnavailableException, Optional } from '@nestjs/common';
import { CacheService } from '../../common/redis/cache.service';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { PrismaService } from '../../prisma/prisma.service';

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
    // 503 when down: monitors read the status code. ECS health uses /ready only, so a Redis
    // outage never takes a task out of service (the API runs without Redis).
    if (!this.cache) throw new ServiceUnavailableException({ status: 'no-redis', ok: false });
    if (!(await this.cache.ping())) throw new ServiceUnavailableException({ status: 'down', ok: false });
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
