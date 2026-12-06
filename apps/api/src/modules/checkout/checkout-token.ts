import * as crypto from 'crypto';
import { env } from '../../config/env.config';

/** What a payment link carries. Signed, so the public payment routes can trust it. */
export interface CheckoutClaims {
  /** booking = service job, part = spare-part order */
  kind: 'booking' | 'part';
  /** bookingId or sparePartOrderId */
  id: string;
  /** Gateway (Razorpay) order id */
  orderId: string;
  amountInPaise: number;
  currency: string;
  customerProfileId: string;
  userId: string;
  returnUrl: string;
  /** Unix seconds */
  expires: number;
}

// A different purpose label from the upload-link signer, so one kind of link can never pass as the other.
const PURPOSE = 'weyro-checkout-v1';
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const mac = (body: string) =>
  crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update(`${PURPOSE}:${body}`).digest('base64url');

export function signCheckout(claims: Omit<CheckoutClaims, 'expires'>, ttlSeconds = 2 * 3600): string {
  // Long enough to finish a UPI payment; a late callback is still settled by the webhook/reconcile job.
  const body = b64(JSON.stringify({ ...claims, expires: Math.floor(Date.now() / 1000) + ttlSeconds }));
  return `${body}.${mac(body)}`;
}

/** The claims, or null when the link was altered or has expired. */
export function verifyCheckout(token: string | undefined): CheckoutClaims | null {
  if (!token || token.length > 4096) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = mac(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as CheckoutClaims;
    return claims.expires > Date.now() / 1000 ? claims : null;
  } catch {
    return null;
  }
}

/**
 * Where the customer may be sent back to after paying. Prevents the payment link being used to
 * redirect people to an arbitrary site.
 *   always: the app (weyro://)
 *   production: the web app origins in CORS_ORIGINS
 *   development: also Expo Go (exp://) and http(s) on localhost or a private LAN address
 */
export function isAllowedReturnUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === 'weyro:') return true;
  const dev = env.NODE_ENV !== 'production';
  if (dev && (url.protocol === 'exp:' || url.protocol === 'exps:')) return true;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  const allowedOrigins = env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter((o) => o && o !== '*');
  if (allowedOrigins.includes(url.origin)) return true;
  return (
    dev &&
    (url.hostname === 'localhost' ||
      url.hostname === '127.0.0.1' ||
      /^(10|192\.168)\./.test(url.hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(url.hostname))
  );
}
