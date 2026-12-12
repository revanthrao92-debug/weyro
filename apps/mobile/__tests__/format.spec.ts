import { bookingStatusTone, formatRupees, labelize, refOf, titleize, dayHeading, partOrderStatusTone, verificationStatusTone } from '../src/utils/format';

describe('titleize', () => {
  it('replaces every underscore, not just the first', () => {
    expect(titleize('PROVIDER_EN_ROUTE')).toBe('Provider en route');
    expect(titleize('HELD_IN_ESCROW')).toBe('Held in escrow');
  });

  it('labelize uses the same sentence case', () => {
    expect(labelize('QUOTES_RECEIVED')).toBe('Quotes received');
  });
});

describe('bookingStatusTone', () => {
  it('gives each job stage its own tone', () => {
    expect(bookingStatusTone('CONFIRMED')).toBe('info');
    expect(bookingStatusTone('PROVIDER_EN_ROUTE')).toBe('info');
    expect(bookingStatusTone('IN_PROGRESS')).toBe('progress');
    expect(bookingStatusTone('COMPLETED')).toBe('success');
    expect(bookingStatusTone('DISPUTED')).toBe('danger');
    expect(bookingStatusTone('CANCELLED')).toBe('danger');
  });
});

describe('formatRupees (the one rupee format)', () => {
  it('whole rupees: no decimals, Indian grouping', () => {
    expect(formatRupees(749)).toBe('₹749');
    expect(formatRupees(413077)).toBe('₹4,13,077');
  });
  it('paise are shown with two digits, never rounded away', () => {
    expect(formatRupees('1899.5')).toBe('₹1,899.50');
    expect(formatRupees(1899.999)).toBe('₹1,900');
  });
  it('missing or bad values read as ₹0', () => {
    expect(formatRupees(null)).toBe('₹0');
    expect(formatRupees(undefined)).toBe('₹0');
    expect(formatRupees('abc')).toBe('₹0');
  });
});

describe('refOf', () => {
  it('shows the Weyro reference number', () => {
    expect(refOf({ ref: 'J-261127-0042-6', id: 'd50c8c42-aaaa-bbbb' })).toBe('J-261127-0042-6');
  });
  it('falls back to a short ID when an older server sends no number', () => {
    expect(refOf({ id: 'd50c8c42-aaaa-bbbb' })).toBe('#D50C8C42');
    expect(refOf({ ref: '', id: 'd50c8c42-aaaa-bbbb' })).toBe('#D50C8C42');
  });
});

describe('dayHeading', () => {
  const at = (daysAgo: number) => {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    return d.toISOString();
  };
  it('says Today and Yesterday by calendar day', () => {
    expect(dayHeading(at(0))).toBe('Today');
    expect(dayHeading(at(1))).toBe('Yesterday');
  });
  it('shows a short date for older days', () => {
    expect(dayHeading('2026-03-05T10:00:00')).toBe('5 Mar');
  });
});

describe('partOrderStatusTone', () => {
  it('maps every spare-part order status, with refunds neutral', () => {
    expect(partOrderStatusTone('PENDING')).toBe('warning');
    expect(partOrderStatusTone('PAID')).toBe('success');
    expect(partOrderStatusTone('CANCELLED')).toBe('danger');
    expect(partOrderStatusTone('FAILED')).toBe('danger');
    expect(partOrderStatusTone('REFUNDED')).toBe('neutral');
  });
});

describe('verificationStatusTone', () => {
  it('is green when verified, amber when pending, red otherwise', () => {
    expect(verificationStatusTone('VERIFIED')).toBe('success');
    expect(verificationStatusTone('PENDING')).toBe('warning');
    expect(verificationStatusTone('REJECTED')).toBe('danger');
  });
});
