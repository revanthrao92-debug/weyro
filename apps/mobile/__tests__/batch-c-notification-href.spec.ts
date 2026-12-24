import { notificationHref } from '../src/lib/notificationHref';

const UUID = 'd8d7a3ae-0653-4c7d-8350-9f5837cd08dd';

/** Audit #44: push payloads are untrusted — data.route must hit an allow-list and ids must be UUIDs. */
describe('notificationHref route allow-list (audit #44)', () => {
  it('accepts known routes', () => {
    expect(notificationHref({ route: '/bookings' }, 'CUSTOMER')).toBe('/bookings');
    expect(notificationHref({ route: '/my-quotes' }, 'PROVIDER')).toBe('/my-quotes');
    expect(notificationHref({ route: `/booking/${UUID}` }, 'CUSTOMER')).toBe(`/booking/${UUID}`);
  });

  it('opens the documents screen from an approval alert, and nothing longer', () => {
    const data = { type: 'PROVIDER_APPROVED', audience: 'provider', route: '/verification' };
    expect(notificationHref(data, 'PROVIDER')).toBe('/verification');
    expect(notificationHref({ route: '/verification?new=1' }, 'PROVIDER')).toBeNull();
    expect(notificationHref({ route: '/verification/x' }, 'PROVIDER')).toBeNull();
  });

  it('rejects arbitrary or crafted routes', () => {
    expect(notificationHref({ route: '/admin/users' }, 'CUSTOMER')).toBeNull();
    expect(notificationHref({ route: '/bookings?redirect=evil' }, 'CUSTOMER')).toBeNull();
    expect(notificationHref({ route: 'driver-go/bookings/x' }, 'CUSTOMER')).toBeNull(); // dodges the leading-slash filter
    expect(notificationHref({ route: 'https://evil.example/phish' }, 'CUSTOMER')).toBeNull();
  });

  it('rejects non-UUID ids in the id-built hrefs', () => {
    expect(notificationHref({ bookingId: '../../admin' }, 'CUSTOMER')).toBeNull();
    expect(notificationHref({ orderId: `${UUID}x` }, 'CUSTOMER')).toBeNull();
    expect(notificationHref({ type: 'new_request', requestId: 'r9' }, 'PROVIDER')).toBeNull();
  });

  it('still builds hrefs from valid UUID ids', () => {
    expect(notificationHref({ type: 'new_request', requestId: UUID }, 'PROVIDER')).toBe(`/requests/${UUID}`);
    expect(notificationHref({ bookingId: UUID }, 'CUSTOMER')).toBe(`/booking/${UUID}`);
    expect(notificationHref({ orderId: UUID }, 'CUSTOMER')).toBe(`/order/${UUID}`);
  });
});
