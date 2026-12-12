import { MiddlewareConsumer, Module, NestModule, NotFoundException } from '@nestjs/common';
import { DriverGoController } from './driver-go.controller';
import { DriverGoCustomerController } from './driver-go-customer.controller';
import { DriverGoService } from './driver-go.service';
import { DriverGoCustomerService } from './driver-go-customer.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { env } from '../../config/env.config';

/**
 * Feature flag FEATURE_DRIVER_GO: while off, every Driver Go route answers 404 as if it didn't exist.
 * Middleware (not a guard) so it runs before the global login guard: a guard would answer a
 * logged-out caller 401, which tells them the route exists. Read per request, so tests can flip it.
 */
export function driverGoEnabled(_req: unknown, _res: unknown, next: () => void): void {
  if (!env.FEATURE_DRIVER_GO) throw new NotFoundException();
  next();
}

@Module({
  imports: [NotificationsModule],
  controllers: [DriverGoController, DriverGoCustomerController],
  providers: [DriverGoService, DriverGoCustomerService],
  exports: [DriverGoService, DriverGoCustomerService],
})
export class DriverGoModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(driverGoEnabled).forRoutes(DriverGoController, DriverGoCustomerController);
  }
}
