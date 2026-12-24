import {
  accountInterface,
  roleButtonLabel,
  roleMatches,
  roleMismatchMessage,
} from '../src/auth/entryRole';

describe('login entry role mapping', () => {
  it('maps customers and customer-only BOTH accounts to Customer', () => {
    expect(accountInterface({ role: 'CUSTOMER' })).toBe('CUSTOMER');
    expect(accountInterface({ role: 'BOTH', providerProfile: null })).toBe(
      'CUSTOMER',
    );
  });

  it('maps parts dealers to Dealer', () => {
    expect(
      accountInterface({
        role: 'PROVIDER',
        providerProfile: { providerType: 'PARTS_DEALER' },
      }),
    ).toBe('DEALER');
  });

  it.each(['MECHANIC', 'GARAGE', 'AUTHORIZED_CENTER'])(
    'maps %s to Mechanic / Garage',
    (providerType) => {
      expect(
        accountInterface({
          role: 'PROVIDER',
          providerProfile: { providerType },
        }),
      ).toBe('MECHANIC');
    },
  );

  it.each(['TOWING', 'ROADSIDE', 'DRIVER'])(
    'maps %s to Other',
    (providerType) => {
      expect(
        accountInterface({
          role: 'PROVIDER',
          providerProfile: { providerType },
        }),
      ).toBe('OTHER');
    },
  );

  it('maps admins to Other with an Admin-specific error', () => {
    const admin = { role: 'ADMIN', providerProfile: null };
    expect(accountInterface(admin)).toBe('OTHER');
    expect(roleMatches(admin, 'OTHER')).toBe(true);
    expect(roleMismatchMessage(admin)).toBe(
      'This account signs in as Admin. Select Provider, then Other, and try again.',
    );
  });

  it('rejects a mismatched interface selection', () => {
    const dealer = {
      role: 'PROVIDER',
      providerProfile: { providerType: 'PARTS_DEALER' },
    };
    expect(roleMatches(dealer, 'CUSTOMER')).toBe(false);
    expect(roleMismatchMessage(dealer)).toBe(
      'This account signs in as Dealer. Select Provider, then Dealer, and try again.',
    );
  });

  it('tells a customer to select the Customer tab', () => {
    expect(roleMismatchMessage({ role: 'CUSTOMER' })).toBe(
      'This account signs in as Customer. Select Customer and try again.',
    );
  });

  it.each([
    ['GARAGE', 'Mechanic / Garage'],
    ['TOWING', 'Other'],
  ])('points a %s to Provider, then %s', (providerType, label) => {
    expect(roleMismatchMessage({ role: 'PROVIDER', providerProfile: { providerType } })).toBe(
      `This account signs in as ${label}. Select Provider, then ${label}, and try again.`,
    );
  });

  it('exposes button labels', () => {
    expect(roleButtonLabel('MECHANIC')).toBe('Mechanic / Garage');
    expect(roleButtonLabel('OTHER')).toBe('Other');
  });
});
