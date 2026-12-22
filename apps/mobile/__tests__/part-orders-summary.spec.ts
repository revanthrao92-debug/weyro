import { partOrdersSummary } from '../src/utils/partOrders';

describe('customer part orders header', () => {
  it('counts what is loaded, with "+" while older orders are still to load', () => {
    expect(partOrdersSummary(2, 50, true)).toBe('2 awaiting payment · 50+ total');
    expect(partOrdersSummary(0, 7, false)).toBe('0 awaiting payment · 7 total');
  });

  it('says so when there are none', () => {
    expect(partOrdersSummary(0, 0, false)).toBe('No orders yet');
  });
});
