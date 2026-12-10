import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import { FailOpenThrottlerStorage } from './common/throttling/fail-open-throttler.storage';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './common/redis/redis.module';
import { SessionRevocationModule } from './common/auth/session-revocation.module';
import { AuthModule } from './modules/auth/auth.module';
import { DamageRequestsModule } from './modules/damage-requests/damage-requests.module';
import { QuotationsModule } from './modules/quotations/quotations.module';
import { AdminModule } from './modules/admin/admin.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { CheckoutModule } from './modules/checkout/checkout.module';
import { SparePartsModule } from './modules/spare-parts/spare-parts.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ChatModule } from './modules/chat/chat.module';
import { CustomersModule } from './modules/customers/customers.module';
import { ProvidersModule } from './modules/providers/providers.module';
import { DriverGoModule } from './modules/driver-go/driver-go.module';
import { HealthModule } from './modules/health/health.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { RolesGuard } from './common/guards/roles.guard';
import { requestThrottleTracker } from './common/guards/throttle-tracker';
import { IpFloodGuard } from './common/guards/ip-flood.guard';
import { SafetyModule } from './modules/safety/safety.module';
import { PrismaExceptionFilter } from './common/filters/prisma-exception.filter';
import { ZodValidationPipe } from './common/pipes/zod-validation.pipe';
import { MediaUrlInterceptor } from './common/interceptors/media-url.interceptor';
import { IdempotencyInterceptor } from './common/interceptors/idempotency.interceptor';
import { PinoLogger } from './common/logger/pino.logger';
import { env } from './config/env.config';

// STEP 7 — Redis-backed throttler storage when REDIS_URL is present; the
// in-memory storage remains the fallback for single-instance dev/test.
const USE_REDIS_THROTTLER = Boolean(env.REDIS_URL);
// Dev/load-test switch (refused in production by env validation).
const THROTTLE_OFF = env.THROTTLE_DISABLED === 'true';
if (THROTTLE_OFF) console.warn('⚠️  THROTTLE_DISABLED=true: the HTTP rate limiter is OFF (development only).');

@Module({
  imports: [
    ThrottlerModule.forRoot(
      USE_REDIS_THROTTLER
        ? {
            throttlers: [
              {
                ttl: 60000,
                limit: 100,
                getTracker: requestThrottleTracker,
              },
            ],
            // H3: fail fast (no offline queue, short timeouts) and fall back to memory on error.
            storage: new FailOpenThrottlerStorage(
              new ThrottlerStorageRedisService(env.REDIS_URL, {
                enableOfflineQueue: false,
                maxRetriesPerRequest: 1,
                connectTimeout: 2_000,
                commandTimeout: 500,
              }),
            ),
            skipIf: () => THROTTLE_OFF,
          }
        : {
            throttlers: [
              {
                ttl: 60000,
                limit: 100,
                getTracker: (req: Record<string, any>) =>
                  req.user?.sub ? `user:${req.user.sub}` : `ip:${req.ip}`,
              },
            ],
            skipIf: () => THROTTLE_OFF,
          },
    ),
    ScheduleModule.forRoot(),
    PrismaModule,
    RedisModule,
    SessionRevocationModule,
    AuthModule,
    DamageRequestsModule,
    QuotationsModule,
    PaymentsModule,
    CheckoutModule,
    SparePartsModule,
    UploadsModule,
    NotificationsModule,
    ChatModule,
    CustomersModule,
    ProvidersModule,
    DriverGoModule,
    AdminModule,
    SafetyModule,
    TasksModule,
    HealthModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: PrismaExceptionFilter,
    },
    {
      provide: APP_PIPE,
      useClass: ZodValidationPipe,
    },
    {
      // H4: first, so requests that fail authentication are counted too.
      provide: APP_GUARD,
      useClass: IpFloodGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      // Runs last so authenticated requests are tracked per user, while
      // public routes fall back to the client IP.
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      // C3: outermost on purpose — the idempotency cache stores raw keys and
      // replays are re-signed on the way out, so cached bodies never go stale.
      provide: APP_INTERCEPTOR,
      useClass: MediaUrlInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: IdempotencyInterceptor,
    },
    PinoLogger,
  ],
})
export class AppModule {}
