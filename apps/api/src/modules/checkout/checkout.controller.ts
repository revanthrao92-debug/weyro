import { Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { CheckoutService } from './checkout.service';

const startCheckoutSchema = z
  .object({
    bookingId: z.string().uuid().optional(),
    sparePartOrderId: z.string().uuid().optional(),
    returnUrl: z.string().min(1).max(500),
  })
  .strict();

const INVALID_LINK =
  '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><p style="font-family:system-ui;padding:24px">This payment link has expired. Go back to the app and tap Pay again.</p>';

@Controller('payments')
export class CheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

  /** The logged-in customer asks for a payment link for a booking or a parts order. */
  @Post('checkout')
  @Roles('CUSTOMER', 'BOTH')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  start(
    @CurrentUser() user: AuthUserPayload,
    @Body(new ZodValidationPipe(startCheckoutSchema)) body: z.infer<typeof startCheckoutSchema>,
  ) {
    return this.checkout.start(user, body);
  }

  /** The payment page (opened in the in-app browser). Trust comes from the signed link, not a login. */
  @Public()
  @Get('checkout-page')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  page(@Query('t') token: string, @Res() res: any) {
    const page = this.checkout.renderPage(token);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (!page) return res.status(410).send(INVALID_LINK);
    // Replaces helmet's strict default for this one page: Razorpay's scripts and frames only, plus our nonce'd script.
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'none'",
        `script-src https://*.razorpay.com 'nonce-${page.nonce}'`,
        `style-src 'nonce-${page.nonce}' 'unsafe-inline'`,
        'frame-src https://*.razorpay.com',
        'connect-src https://*.razorpay.com',
        'img-src https: data:',
        'font-src https: data:',
        `form-action 'self' https://*.razorpay.com ${page.returnTarget}`,
        "frame-ancestors 'none'",
        "base-uri 'none'",
      ].join('; '),
    );
    return res.send(page.html);
  }

  /** Razorpay posts the result here (form post), then the customer is sent back to the app. */
  @Public()
  @Post('checkout-callback')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async callback(@Query('t') token: string, @Body() body: Record<string, unknown>, @Res() res: any) {
    const next = await this.checkout.complete(token, body ?? {});
    res.setHeader('Cache-Control', 'no-store');
    if (!next) return res.status(410).type('html').send(INVALID_LINK);
    return res.redirect(303, next);
  }
}
