import { Injectable, Logger, Optional } from '@nestjs/common';
import Razorpay from 'razorpay';
import * as crypto from 'crypto';
import {
  CreateOrderParams,
  CreateOrderResult,
  PaymentGateway,
  RefundPaymentParams,
  RefundPaymentResult,
  VerifyPaymentParams,
} from '../interfaces/payment-gateway.interface';
import { env } from '../../../config/env.config';

@Injectable()
export class RazorpayPaymentGateway implements PaymentGateway {
  private readonly logger = new Logger(RazorpayPaymentGateway.name);
  private readonly instance: Razorpay;
  private readonly keySecret: string;
  private readonly webhookSecret: string;

  constructor(
    // Options exist for direct construction in tests; as a Nest provider this
    // dependency must be optional or the app cannot boot with Razorpay keys set.
    @Optional()
    options?: {
      keyId?: string;
      keySecret?: string;
      webhookSecret?: string;
    },
  ) {
    const keyId = options?.keyId || env.RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID;
    const keySecret = options?.keySecret || env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET;
    // H1 fix: the webhook secret MUST be independently configured. Falling
    // back to the API key secret let a single secret leak forge captured
    // webhooks. Real webhook signing secrets are only required when webhooks
    // are used; an explicit empty value disables webhook verification rather
    // than silently reusing the API secret.
    const webhookSecret =
      options?.webhookSecret ||
      env.RAZORPAY_WEBHOOK_SECRET ||
      process.env.RAZORPAY_WEBHOOK_SECRET;

    if (!keyId || !keySecret) {
      throw new Error('Razorpay keys must be configured to use RazorpayPaymentGateway');
    }
    // Recognized placeholder shapes (dev defaults) must never reach production.
    const looksLikePlaceholder =
      /^rzp_.*(placeholder|sample|test_placeholder)/i.test(webhookSecret ?? '');
    if (
      process.env.NODE_ENV === 'production' &&
      (!webhookSecret || looksLikePlaceholder || webhookSecret === keySecret)
    ) {
      throw new Error(
        'RAZORPAY_WEBHOOK_SECRET must be set to an independent, non-placeholder value in production',
      );
    }
    if (process.env.NODE_ENV !== 'production' && !webhookSecret) {
      throw new Error(
        'RAZORPAY_WEBHOOK_SECRET is required whenever the Razorpay gateway is enabled',
      );
    }
    this.keySecret = keySecret;
    this.webhookSecret = webhookSecret || '';
    this.instance = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });
  }

  /**
   * The SDK rejects with a plain { statusCode, error: { code, description } }
   * object, so callers logged "[object Object]" and could not classify it
   * (e.g. reconcile's isNotFound never matched "The id provided does not exist").
   */
  private call<T>(request: Promise<T>): Promise<T> {
    return request.catch((err: any) => {
      if (err instanceof Error) throw err;
      const error = new Error(
        err?.error?.description || err?.error?.reason || `Razorpay request failed (${err?.statusCode ?? 'no status'})`,
      ) as Error & { statusCode?: number; code?: string };
      error.statusCode = err?.statusCode;
      error.code = err?.error?.code;
      throw error;
    });
  }

  async createOrder(params: CreateOrderParams): Promise<CreateOrderResult> {
    const order = await this.call(this.instance.orders.create({
      amount: params.amountInPaise,
      currency: params.currency,
      receipt: params.receipt,
      notes: params.notes,
    }));

    return {
      orderId: order.id,
      amount: Number(order.amount),
      currency: order.currency,
    };
  }

  /**
   * H2: authoritative server-to-server fetch of a payment from Razorpay.
   * Used to bind amount/currency/order to the local record before any
   * client-driven "verify" marks money as captured.
   */
  supportsServerBinding(): boolean {
    return true;
  }

  async fetchPayment(
    paymentId: string,
  ): Promise<{
    id: string;
    order_id: string;
    amount: number;
    currency: string;
    status: string;
  }> {
    const payment = await this.call(this.instance.payments.fetch(paymentId));
    return {
      id: payment.id,
      order_id: payment.order_id,
      amount: Number(payment.amount),
      currency: payment.currency,
      status: payment.status,
    };
  }

  /** M4: capture an authorized payment for the server-side expected amount. */
  async capturePayment(
    paymentId: string,
    amountInPaise: number,
    currency: string,
  ): Promise<{ id: string; order_id: string; amount: number; currency: string; status: string }> {
    const payment = await this.call(this.instance.payments.capture(paymentId, amountInPaise, currency));
    return {
      id: payment.id,
      order_id: payment.order_id,
      amount: Number(payment.amount),
      currency: payment.currency,
      status: payment.status,
    };
  }

  verifyPaymentSignature(params: VerifyPaymentParams): boolean {
    const { orderId, paymentId, signature } = params;
    try {
      const generatedSignature = crypto
        .createHmac('sha256', this.keySecret)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');

      const sigBuf = Buffer.from(signature, 'utf8');
      const expBuf = Buffer.from(generatedSignature, 'utf8');

      if (sigBuf.length !== expBuf.length) {
        return false;
      }

      return crypto.timingSafeEqual(sigBuf, expBuf);
    } catch (err: any) {
      this.logger.error(`Error verifying payment signature: ${err.message}`);
      return false;
    }
  }

  verifyWebhookSignature(rawBody: string | Buffer, signature: string): boolean {
    try {
      const payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
      const expectedSignature = crypto
        .createHmac('sha256', this.webhookSecret)
        .update(payload)
        .digest('hex');

      const sigBuf = Buffer.from(signature, 'utf8');
      const expBuf = Buffer.from(expectedSignature, 'utf8');

      if (sigBuf.length !== expBuf.length) {
        return false;
      }

      return crypto.timingSafeEqual(sigBuf, expBuf);
    } catch (err: any) {
      this.logger.error(`Error verifying webhook signature: ${err.message}`);
      return false;
    }
  }

  async fetchOrderPayments(orderId: string): Promise<
    {
      id: string;
      order_id: string;
      amount: number;
      currency: string;
      status: string;
    }[]
  > {
    const result = await this.call(this.instance.orders.fetchPayments(orderId));
    return (result.items ?? []).map((payment: any) => ({
      id: payment.id,
      order_id: payment.order_id,
      amount: Number(payment.amount),
      currency: payment.currency,
      status: payment.status,
    }));
  }

  async findRefund(
    paymentId: string,
    amountInPaise?: number,
    skipIds: string[] = [],
  ): Promise<RefundPaymentResult | null> {
    const result = await this.call(this.instance.payments.fetchMultipleRefund(paymentId));
    const existing = (result.items ?? []).find(
      // A failed refund returned no money: reusing it would send nothing.
      (refund: any) =>
        refund.status !== 'failed' &&
        !skipIds.includes(refund.id) &&
        (amountInPaise === undefined || Number(refund.amount) === amountInPaise),
    );
    if (!existing) return null;
    return {
      refundId: existing.id,
      status: existing.status || 'processed',
    };
  }

  async refundPayment(params: RefundPaymentParams): Promise<RefundPaymentResult> {
    const refund = await this.call(this.instance.payments.refund(params.paymentId, {
      amount: params.amountInPaise,
      notes: params.notes,
    }));

    return {
      refundId: refund.id,
      status: (refund as any).status || 'processed',
    };
  }
}
