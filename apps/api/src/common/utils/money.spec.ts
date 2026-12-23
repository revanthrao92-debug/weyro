import { formatRupees } from './money';

describe('formatRupees', () => {
  it('groups in the Indian style and keeps at most 2 decimals', () => {
    expect(formatRupees(25998)).toBe('₹25,998');
    expect(formatRupees('749.5')).toBe('₹749.5');
    expect(formatRupees(1234567.891)).toBe('₹12,34,567.89');
  });
});
