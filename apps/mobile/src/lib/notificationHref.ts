import { FEATURES } from '@/config/features';

/** Where a notification (in-app list or push tap) should take the user. */
export function notificationHref(
  data: Record<string, unknown> | null,
  role?: string | null,
): string | null {
  if (!data) return null;
  if (typeof data.route === 'string') {
    return !FEATURES.driverGo && /^\/driver[-/]/.test(data.route) ? null : data.route;
  }

  if (typeof data.orderId === 'string') return `/order/${data.orderId}`;
  // A new request near a garage: open it so they can quote straight away.
  if (data.type === 'new_request' && typeof data.requestId === 'string') return `/requests/${data.requestId}`;
  if (typeof data.requestId === 'string') {
    return role === 'CUSTOMER' ? `/requests/${data.requestId}` : '/my-quotes';
  }
  if (typeof data.driverBookingId === 'string') {
    // Driver Go switched off: the notification stays readable, the tap goes nowhere.
    if (!FEATURES.driverGo) return null;
    return role === 'CUSTOMER'
      ? `/driver-go/bookings/${data.driverBookingId}`
      : `/driver-booking/${data.driverBookingId}`;
  }
  if (typeof data.bookingId === 'string') {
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
