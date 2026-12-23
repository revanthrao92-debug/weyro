import { canCancelPartOrder, partOrdersSummary } from '../src/utils/partOrders';

describe('customer part orders header', () => {
  it('counts what is loaded, with "+" while older orders are still to load', () => {
    expect(partOrdersSummary(2, 50, true)).toBe('2 awaiting payment · 50+ total');
    expect(partOrdersSummary(0, 7, false)).toBe('0 awaiting payment · 7 total');
  });

  it('says so when there are none', () => {
    expect(partOrdersSummary(0, 0, false)).toBe('No orders yet');
  });
});

describe('cancelling a parts order (Refund Policy: "cancel in the app until it is paid")', () => {
  it('only an unpaid order can be cancelled (the API refuses anything else)', () => {
    expect(canCancelPartOrder({ status: 'PENDING', viewer: 'buyer' })).toBe(true);
    for (const status of ['PAID', 'FAILED', 'CANCELLED', 'REFUNDED']) {
      expect(canCancelPartOrder({ status, viewer: 'buyer' })).toBe(false);
    }
  });

  it('only by the buyer: not the dealer, and not an admin looking at it (no viewer)', () => {
    expect(canCancelPartOrder({ status: 'PENDING', viewer: 'seller' })).toBe(false);
    expect(canCancelPartOrder({ status: 'PENDING' })).toBe(false);
  });
});
