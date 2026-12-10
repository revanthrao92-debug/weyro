/* global describe, it, expect, jest, afterEach */
/**
 * Driver Go is hidden at launch (EXPO_PUBLIC_FEATURE_DRIVER_GO missing = off). Switched on, the app
 * behaves exactly as before.
 */
type Shared = typeof import('../src/components/home/customer/shared');
type Href = typeof import('../src/lib/notificationHref');

/** Load the modules fresh with the flag set (or unset) the way a build would read it. */
function load(flag: string | undefined): { shared: Shared; href: Href } {
  const saved = process.env.EXPO_PUBLIC_FEATURE_DRIVER_GO;
  if (flag === undefined) delete process.env.EXPO_PUBLIC_FEATURE_DRIVER_GO;
  else process.env.EXPO_PUBLIC_FEATURE_DRIVER_GO = flag;
  let out!: { shared: Shared; href: Href };
  jest.isolateModules(() => {
    // require (not import): the modules must load fresh inside isolateModules with the flag just set.
    out = {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      shared: require('../src/components/home/customer/shared'),
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      href: require('../src/lib/notificationHref'),
    };
  });
  if (saved === undefined) delete process.env.EXPO_PUBLIC_FEATURE_DRIVER_GO;
  else process.env.EXPO_PUBLIC_FEATURE_DRIVER_GO = saved;
  return out;
}

const labels = (s: Shared) => s.SERVICES.map((service) => service.label);

describe('Driver Go feature flag (app)', () => {
  afterEach(() => jest.resetModules());

  it.each([[undefined], ['false'], ['']])('flag %p: Home has no Driver Go tile, the other five stay', (flag) => {
    const { shared } = load(flag);
    expect(labels(shared)).toEqual(['Repair', 'Car service', 'Spare parts', 'Towing', 'Roadside SOS']);
    expect(shared.SERVICES.some((service) => service.go.startsWith('/driver'))).toBe(false);
  });

  it('flag off: Driver Go notifications open nothing; others still open', () => {
    const { href } = load(undefined);
    expect(href.notificationHref({ driverBookingId: 'b1' }, 'CUSTOMER')).toBeNull();
    expect(href.notificationHref({ driverBookingId: 'b1' }, 'PROVIDER')).toBeNull();
    expect(href.notificationHref({ route: '/driver-go/bookings/b1' }, 'CUSTOMER')).toBeNull();
    expect(href.notificationHref({ route: '/driver-booking/b1' }, 'PROVIDER')).toBeNull();
    expect(href.notificationHref({ bookingId: 'k1' }, 'CUSTOMER')).toBe('/booking/k1');
    expect(href.notificationHref({ route: '/bookings' }, 'CUSTOMER')).toBe('/bookings');
  });

  it("flag 'true': everything is back exactly as before", () => {
    const { shared, href } = load('true');
    expect(labels(shared)).toEqual(['Repair', 'Car service', 'Spare parts', 'Towing', 'Roadside SOS', 'Driver Go']);
    expect(shared.SERVICES.find((s) => s.label === 'Driver Go')?.go).toBe('/driver-go');
    expect(href.notificationHref({ driverBookingId: 'b1' }, 'CUSTOMER')).toBe('/driver-go/bookings/b1');
    expect(href.notificationHref({ driverBookingId: 'b1' }, 'PROVIDER')).toBe('/driver-booking/b1');
  });
});
