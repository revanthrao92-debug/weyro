import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { SparePartsModule } from '../spare-parts/spare-parts.module';
import { CheckoutController } from './checkout.controller';
import { CheckoutService } from './checkout.service';

/** Hosted Razorpay checkout for bookings and spare-part orders (uses both modules, so it sits outside both). */
@Module({
  imports: [PaymentsModule, SparePartsModule],
  controllers: [CheckoutController],
  providers: [CheckoutService],
})
export class CheckoutModule {}
