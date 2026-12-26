import { refundWaitingText, refundsWaitingSummary } from '../src/utils/refunds';
import { unpaidOrderText } from '../src/utils/partOrders';
import { notificationHref } from '../src/lib/notificationHref';

describe('manual refunds', () => {
  it('tells the customer how much and by when', () => {
    expect(refundWaitingText(900)).toContain('Weyro will refund ₹900 within 24 hours');
  });

  it('counts what waits for the admin and what is late', () => {
    expect(refundsWaitingSummary([])).toBe('Nothing waiting');
    expect(refundsWaitingSummary(undefined, true)).toContain('Could not load'); // never looks like "nothing"
    expect(refundsWaitingSummary([{ overdue: false }])).toBe('1 waiting');
    expect(refundsWaitingSummary([{ overdue: true }, { overdue: false }])).toBe('2 waiting, 1 over 24 hours');
  });

  it('a cancelled parts order promises money only when some was taken', () => {
    expect(unpaidOrderText('CANCELLED', { refundWaiting: true, totalAmount: 300 }).body).toContain('₹300');
    expect(unpaidOrderText('CANCELLED', { refundWaiting: false, totalAmount: 300 }).body).not.toContain('24 hours');
    expect(unpaidOrderText('CANCELLED').body).not.toContain('automatically');
  });

  it('the admin alert opens the refund list', () => {
    expect(notificationHref({ type: 'REFUND_WAITING' }, 'ADMIN')).toBe('/admin-refunds');
    expect(notificationHref({ type: 'REFUND_WAITING' }, 'CUSTOMER')).toBeNull();
  });
});
