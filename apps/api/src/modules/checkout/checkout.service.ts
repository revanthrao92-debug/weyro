import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { env } from '../../config/env.config';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { PaymentsService } from '../payments/payments.service';
import { selectedGateway } from '../payments/payments.module';
import { SparePartsService } from '../spare-parts/spare-parts.service';
import { CheckoutClaims, isAllowedReturnUrl, signCheckout, verifyCheckout } from './checkout-token';

export interface StartCheckoutInput {
  bookingId?: string;
  sparePartOrderId?: string;
  returnUrl: string;
}

/** Razorpay's form post to callback_url: success fields, or error[...] fields on failure. */
export type CheckoutCallbackBody = Record<string, unknown>;

/**
 * Hosted checkout: the app opens a signed link to a small page that runs Razorpay Checkout. Razorpay
 * posts the result back here; we verify it with the existing payment checks (signature, amount,
 * capture) and send the customer back to the app. No Razorpay code runs inside the app itself.
 */
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly spareParts: SparePartsService,
  ) {}

  private apiBase(): string {
    return (env.API_PUBLIC_URL?.replace(/\/+$/, '') || `http://localhost:${env.PORT}`) + '/api/v1';
  }

  async start(user: AuthUserPayload, input: StartCheckoutInput): Promise<{ checkoutUrl: string }> {
    if (!isAllowedReturnUrl(input.returnUrl)) {
      throw new BadRequestException('This return address is not allowed');
    }
    if (!user.customerProfileId) {
      throw new ForbiddenException('Only customers can pay');
    }
    if (Boolean(input.bookingId) === Boolean(input.sparePartOrderId)) {
      throw new BadRequestException('Send either bookingId or sparePartOrderId');
    }

    let claims: Omit<CheckoutClaims, 'expires'>;
    if (input.bookingId) {
      // Reuses the existing order creation: ownership, booking state and the one-order-per-payment race guard.
      const order = await this.payments.createOrder({ bookingId: input.bookingId }, user);
      claims = {
        kind: 'booking',
        id: input.bookingId,
        orderId: order.orderId,
        amountInPaise: Math.round(order.amount * 100),
        currency: order.currency,
        customerProfileId: user.customerProfileId,
        userId: user.sub,
        returnUrl: input.returnUrl,
      };
    } else {
      const order = await this.prisma.sparePartOrder.findUnique({ where: { id: input.sparePartOrderId } });
      if (!order) throw new NotFoundException('Order not found');
      if (order.customerId !== user.customerProfileId) {
        throw new ForbiddenException('You can only pay for your own orders');
      }
      // FAILED stays payable: Razorpay allows another attempt on the same order.
      if (order.status !== 'PENDING' && order.status !== 'FAILED') {
        throw new ConflictException(`This order is ${order.status.toLowerCase()}`);
      }
      if (!order.gatewayOrderId) throw new ConflictException('This order has no payment started');
      claims = {
        kind: 'part',
        id: order.id,
        orderId: order.gatewayOrderId,
        amountInPaise: Math.round(Number(order.totalAmount) * 100),
        currency: 'INR',
        customerProfileId: user.customerProfileId,
        userId: user.sub,
        returnUrl: input.returnUrl,
      };
    }
    return { checkoutUrl: `${this.apiBase()}/payments/checkout-page?t=${encodeURIComponent(signCheckout(claims))}` };
  }

  /**
   * The payment page, or null when the link is invalid/expired. Returns the HTML, its CSP nonce and
   * where the page may send the customer back to (the CSP form-action also governs that redirect).
   */
  renderPage(token: string | undefined): { html: string; nonce: string; returnTarget: string } | null {
    const claims = verifyCheckout(token);
    if (!claims) return null;
    const nonce = crypto.randomBytes(16).toString('base64');
    const callback = `${this.apiBase()}/payments/checkout-callback?t=${encodeURIComponent(token as string)}`;
    const cancelUrl = withStatus(claims.returnUrl, 'cancelled', claims);
    const rupees = (claims.amountInPaise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
    // JSON inside <script>: escape "<" so a value can never close the tag.
    const js = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
    const mock = selectedGateway() === 'mock';

    const body = mock
      ? `<p>Test mode: no real money moves.</p>
<form method="post" action="${escapeHtml(callback)}">
  <input type="hidden" name="razorpay_order_id" value="${escapeHtml(claims.orderId)}">
  <input type="hidden" name="razorpay_payment_id" value="pay_mock_${crypto.randomBytes(6).toString('hex')}">
  <input type="hidden" name="razorpay_signature" value="mock_signature">
  <button type="submit">Simulate successful payment</button>
</form>
<a href="${escapeHtml(cancelUrl)}">Cancel</a>`
      : `<p id="msg">Opening secure payment…</p>
<button id="pay" hidden>Pay ₹${rupees}</button>
<a href="${escapeHtml(cancelUrl)}">Cancel</a>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script nonce="${nonce}">
  var rzp = new Razorpay({
    key: ${js(env.RAZORPAY_KEY_ID)},
    order_id: ${js(claims.orderId)},
    amount: ${js(claims.amountInPaise)},
    currency: ${js(claims.currency)},
    name: 'Weyro',
    description: ${js(claims.kind === 'part' ? 'Spare part order' : 'Service booking')},
    callback_url: ${js(callback)},
    redirect: true,
    theme: { color: '#FF5A1F' },
    modal: { ondismiss: function () { location.href = ${js(cancelUrl)}; } }
  });
  var pay = document.getElementById('pay');
  pay.onclick = function () { rzp.open(); };
  pay.hidden = false;
  document.getElementById('msg').textContent = 'Secure payment by Razorpay';
  rzp.open();
</script>`;

    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Weyro payment</title>
<style nonce="${nonce}">
  body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;
       font-family:-apple-system,system-ui,Segoe UI,Roboto,sans-serif;background:#111214;color:#F4F4F2;text-align:center;padding:24px}
  h1{font-size:22px;margin:0} p{margin:0;color:#A9AEB4}
  button{background:#FF5A1F;color:#111214;border:0;border-radius:4px;padding:14px 24px;font-size:16px;font-weight:600;min-width:240px}
  a{color:#A9AEB4}
</style></head><body>
<h1>₹${rupees}</h1>
${body}
</body></html>`;
    return { html, nonce, returnTarget: returnTarget(claims.returnUrl) };
  }

  /** Handles Razorpay's post-back and returns where to send the customer. */
  async complete(token: string | undefined, body: CheckoutCallbackBody): Promise<string | null> {
    const claims = verifyCheckout(token);
    if (!claims) return null;
    const orderId = str(body.razorpay_order_id);
    const paymentId = str(body.razorpay_payment_id);
    const signature = str(body.razorpay_signature);

    if (!orderId || !paymentId || !signature) {
      // Razorpay posts error[...] fields when the customer's payment fails.
      this.logger.warn(`Checkout failed for ${claims.kind} ${claims.id}: ${str((body as any)['error[description]']) || 'no payment details'}`);
      return withStatus(claims.returnUrl, 'failed', claims);
    }
    if (orderId !== claims.orderId) {
      this.logger.warn(`Checkout callback order mismatch for ${claims.kind} ${claims.id}`);
      return withStatus(claims.returnUrl, 'failed', claims);
    }

    // Acting as the customer named in the signed link: the existing checks (signature, amount with
    // Razorpay, capture, idempotent settlement) run unchanged.
    const customer = {
      sub: claims.userId,
      role: 'CUSTOMER',
      customerProfileId: claims.customerProfileId,
    } as AuthUserPayload;
    try {
      if (claims.kind === 'booking') {
        const { status } = await this.payments.verifyPayment(
          { bookingId: claims.id, orderId, paymentId, signature },
          customer,
        );
        // Settled earlier and moved on since (refunded or paid out): the re-read below decides.
        if (status === 'IDEMPOTENT_NOOP') throw new Error('payment is no longer CAPTURED');
      } else {
        await this.spareParts.verifyOrderPayment(claims.id, claims.customerProfileId, {
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        });
      }
      return withStatus(claims.returnUrl, 'paid', claims);
    } catch (err) {
      this.logger.warn(`Checkout verify failed for ${claims.kind} ${claims.id}: ${(err as Error).message}`);
      // The charge may already be captured even though this response failed
      // (DB hiccup, settlement race). Never tell the customer "failed" while
      // their money is held: re-read the record and send them to "paid".
      const settled = await this.settledDespiteError(claims);
      return withStatus(claims.returnUrl, settled ? 'paid' : 'failed', claims);
    }
  }

  /** Refunded never counts as paid: the app would say the money is held, or the part is being packed. */
  private async settledDespiteError(claims: CheckoutClaims): Promise<boolean> {
    try {
      if (claims.kind === 'booking') {
        const payment = await this.prisma.payment.findFirst({
          where: { bookingId: claims.id },
          orderBy: { createdAt: 'desc' },
          select: { status: true, booking: { select: { status: true } } },
        });
        // Money held for a cancelled job is waiting to go back, so it isn't "paid" either.
        if (payment?.booking.status === 'CANCELLED') return false;
        return payment?.status === 'CAPTURED' || payment?.status === 'RELEASED';
      }
      const order = await this.prisma.sparePartOrder.findUnique({
        where: { id: claims.id },
        select: { status: true },
      });
      return order?.status === 'PAID';
    } catch {
      return false;
    }
  }
}

/** The CSP source for a return address: its origin for http(s), its scheme (e.g. weyro:) otherwise. */
function returnTarget(returnUrl: string): string {
  const url = new URL(returnUrl);
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : url.protocol;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function withStatus(returnUrl: string, status: 'paid' | 'failed' | 'cancelled', claims: CheckoutClaims): string {
  const sep = returnUrl.includes('?') ? '&' : '?';
  return `${returnUrl}${sep}status=${status}&kind=${claims.kind}&id=${encodeURIComponent(claims.id)}`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
