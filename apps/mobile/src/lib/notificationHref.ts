import { FEATURES } from '@/config/features';

/**
 * Push payloads and stored notification rows are untrusted input: only routes this app
 * actually navigates to are accepted, and ids must be canonical UUIDs (audit #44).
 */
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const ALLOWED_ROUTE = new RegExp(
  `^/(?:bookings|my-quotes|sos|verification|booking/${UUID}|order/${UUID}|requests/${UUID}|driver-booking/${UUID}|driver-go/bookings/${UUID})$`,
);
const UUID_RE = new RegExp(`^${UUID}$`);
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID_RE.test(value);

// The API marks each alert with `audience` (23 Dec 2026). These lists only route older saved alerts:
// who each type went to. DRIVER_JOB_CANCELLED went to either side, so it has no fallback.
const CUSTOMER_ALERTS = new Set([
  'new_quote',
  'DRIVER_JOB_ACCEPTED',
  'DRIVER_JOB_STARTED',
  'DRIVER_JOB_DECLINED',
  'DRIVER_JOB_EXPIRED',
  'DRIVER_JOB_DRIVER_EN_ROUTE',
  'DRIVER_JOB_ARRIVED',
  'DRIVER_JOB_COMPLETED',
]);
const BUSINESS_ALERTS = new Set(['new_request', 'DRIVER_JOB_REQUESTED', 'QUOTATION_ACCEPTED']);

/**
 * Which side of the app an alert belongs to. The role decides for single-role accounts; a BOTH account
 * is both, so the alert's audience or type decides (unknown types keep the old rule: business side).
 */
function side(data: Record<string, unknown>, role?: string | null): 'customer' | 'business' {
  if (role === 'BOTH') {
    if (data.audience === 'customer') return 'customer';
    if (data.audience === 'provider') return 'business';
    if (typeof data.type === 'string' && CUSTOMER_ALERTS.has(data.type)) return 'customer';
    if (typeof data.type === 'string' && BUSINESS_ALERTS.has(data.type)) return 'business';
  }
  return role === 'CUSTOMER' ? 'customer' : 'business';
}

/** Where a notification (in-app list or push tap) should take the user. */
export function notificationHref(
  data: Record<string, unknown> | null,
  role?: string | null,
): string | null {
  if (!data) return null;
  if (typeof data.route === 'string') {
    if (!ALLOWED_ROUTE.test(data.route)) return null;
    return !FEATURES.driverGo && /^\/driver[-/]/.test(data.route) ? null : data.route;
  }

  // Admin: a refund waits for approval.
  if (data.type === 'REFUND_WAITING') return role === 'ADMIN' ? '/admin-refunds' : null;

  if (isUuid(data.orderId)) return `/order/${data.orderId}`;
  // A new chat message: open that conversation.
  if (isUuid(data.threadId)) return `/messages/${data.threadId}`;
  // A new request near a garage: open it so they can quote straight away.
  if (data.type === 'new_request' && isUuid(data.requestId)) return `/requests/${data.requestId}`;
  if (isUuid(data.requestId)) {
    return side(data, role) === 'customer' ? `/requests/${data.requestId}` : '/my-quotes';
  }
  if (isUuid(data.driverBookingId)) {
    // Driver Go switched off: the notification stays readable, the tap goes nowhere.
    if (!FEATURES.driverGo) return null;
    return side(data, role) === 'customer'
      ? `/driver-go/bookings/${data.driverBookingId}`
      : `/driver-booking/${data.driverBookingId}`;
  }
  if (isUuid(data.bookingId)) {
    if (data.type === 'QUOTATION_ACCEPTED' && side(data, role) === 'business') {
      return '/my-quotes';
    }
    return `/booking/${data.bookingId}`;
  }
  if (data.type === 'QUOTATION_ACCEPTED') {
    return side(data, role) === 'customer' ? '/bookings' : '/my-quotes';
  }
  return null;
}
