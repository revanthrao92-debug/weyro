import { GatewayPaymentInfo, PaymentGateway } from './interfaces/payment-gateway.interface';

/**
 * Razorpay `authorized` only RESERVES the customer's money (the hold lapses after a few days);
 * only `captured` means we have it. Every path that settles a payment (client verify, webhook,
 * reconcile, checkout) goes through this, so "reserved" can never be recorded as "paid".
 *
 * Captures an authorized payment for exactly the expected amount and returns the gateway's view
 * afterwards. Throws when the payment is not (or could not be made) captured.
 */
export async function ensureCaptured(
  gateway: Pick<PaymentGateway, 'capturePayment'>,
  remote: GatewayPaymentInfo,
  expectedMinor: number,
  currency: string,
): Promise<GatewayPaymentInfo> {
  if (remote.status === 'captured') return remote;
  if (remote.status !== 'authorized') {
    throw new Error(`Gateway payment is not captured (status: ${remote.status})`);
  }
  let after: GatewayPaymentInfo;
  try {
    after = await gateway.capturePayment(remote.id, expectedMinor, currency);
  } catch (err: any) {
    throw new Error(`Unable to capture the authorized payment: ${err?.message ?? 'capture failed'}`);
  }
  if (after.status !== 'captured') {
    throw new Error(`Gateway payment is not captured after capture (status: ${after.status})`);
  }
  return after;
}
