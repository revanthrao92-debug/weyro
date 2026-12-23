import { notificationHref } from '../src/lib/notificationHref';

// Driver Go is off for launch; switched on here so its routes can be checked (jest hoists this mock).
jest.mock('../src/config/features', () => ({ FEATURES: { driverGo: true, ads: false } }));

const R = '3f2b8c1e-9a4d-4e57-8c2f-1b6d5e4a3c21';
const D = '6a1d2c3b-4e5f-4a7b-8c9d-0e1f2a3b4c5d';
const B = 'd8d7a3ae-0653-4c7d-8350-9f5837cd08dd';

/** An account that is both customer and business: the alert's type (or audience) decides the side, not the role. */
describe('notificationHref for BOTH accounts', () => {
  it('a quote on their own request opens the request (customer side), not their business quotes', () => {
    expect(notificationHref({ type: 'new_quote', requestId: R }, 'BOTH')).toBe(`/requests/${R}`);
  });

  it('business alerts still open the business side', () => {
    expect(notificationHref({ type: 'new_request', requestId: R }, 'BOTH')).toBe(`/requests/${R}`);
    expect(notificationHref({ type: 'QUOTATION_ACCEPTED', bookingId: B }, 'BOTH')).toBe('/my-quotes');
    expect(notificationHref({ type: 'DRIVER_JOB_REQUESTED', driverBookingId: D }, 'BOTH')).toBe(`/driver-booking/${D}`);
  });

  it('Driver Go updates about their own trip open the customer trip page (older alerts without audience too)', () => {
    for (const type of [
      'DRIVER_JOB_ACCEPTED', 'DRIVER_JOB_STARTED', 'DRIVER_JOB_DECLINED', 'DRIVER_JOB_EXPIRED',
      'DRIVER_JOB_DRIVER_EN_ROUTE', 'DRIVER_JOB_ARRIVED', 'DRIVER_JOB_COMPLETED',
    ]) {
      expect(notificationHref({ type, driverBookingId: D }, 'BOTH')).toBe(`/driver-go/bookings/${D}`);
    }
  });

  it('a cancelled trip goes to whichever side the server says (it is sent to both sides)', () => {
    expect(notificationHref({ type: 'DRIVER_JOB_CANCELLED', driverBookingId: D, audience: 'customer' }, 'BOTH')).toBe(`/driver-go/bookings/${D}`);
    expect(notificationHref({ type: 'DRIVER_JOB_CANCELLED', driverBookingId: D, audience: 'provider' }, 'BOTH')).toBe(`/driver-booking/${D}`);
  });

  it('the audience the server now sends wins over the type', () => {
    expect(notificationHref({ type: 'DRIVER_JOB_ARRIVED', driverBookingId: D, audience: 'customer' }, 'BOTH')).toBe(`/driver-go/bookings/${D}`);
    expect(notificationHref({ requestId: R, audience: 'customer' }, 'BOTH')).toBe(`/requests/${R}`);
  });

  it('single-role accounts and unknown alert types keep the old rule', () => {
    expect(notificationHref({ type: 'new_quote', requestId: R }, 'CUSTOMER')).toBe(`/requests/${R}`);
    expect(notificationHref({ requestId: R }, 'PROVIDER')).toBe('/my-quotes');
    expect(notificationHref({ requestId: R }, 'BOTH')).toBe('/my-quotes');
    expect(notificationHref({ type: 'DRIVER_JOB_ACCEPTED', driverBookingId: D }, 'PROVIDER')).toBe(`/driver-booking/${D}`);
  });
});
