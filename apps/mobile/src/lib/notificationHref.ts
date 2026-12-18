import { FEATURES } from '@/config/features';

/**
 * Push payloads and stored notification rows are untrusted input: only routes this app
 * actually navigates to are accepted, and ids must be canonical UUIDs (audit #44).
 */
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const ALLOWED_ROUTE = new RegExp(
  `^/(?:bookings|my-quotes|sos|booking/${UUID}|order/${UUID}|requests/${UUID}|driver-booking/${UUID}|driver-go/bookings/${UUID})$`,
);
const UUID_RE = new RegExp(`^${UUID}$`);
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID_RE.test(value);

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

  if (isUuid(data.orderId)) return `/order/${data.orderId}`;
  // A new request near a garage: open it so they can quote straight away.
  if (data.type === 'new_request' && isUuid(data.requestId)) return `/requests/${data.requestId}`;
  if (isUuid(data.requestId)) {
    return role === 'CUSTOMER' ? `/requests/${data.requestId}` : '/my-quotes';
  }
  if (isUuid(data.driverBookingId)) {
    // Driver Go switched off: the notification stays readable, the tap goes nowhere.
    if (!FEATURES.driverGo) return null;
    return role === 'CUSTOMER'
      ? `/driver-go/bookings/${data.driverBookingId}`
      : `/driver-booking/${data.driverBookingId}`;
  }
  if (isUuid(data.bookingId)) {
    if (data.type === 'QUOTATION_ACCEPTED' && role !== 'CUSTOMER') {
      return '/my-quotes';
    }
    return `/booking/${data.bookingId}`;
  }
  if (data.type === 'QUOTATION_ACCEPTED') {
    return role === 'CUSTOMER' ? '/bookings' : '/my-quotes';
  }
  return null;
}
