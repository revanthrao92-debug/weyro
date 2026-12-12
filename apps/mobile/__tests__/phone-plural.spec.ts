/* global describe, it, expect */
import { formatPhone, plural } from '../src/utils/format';

describe('formatPhone', () => {
  it.each([
    ['+917000000102', '+91 70000 00102'],
    ['9876543210', '+91 98765 43210'],
    ['09876543210', '+91 98765 43210'],
    ['+91 98765 43210', '+91 98765 43210'],
  ])('%s -> %s', (input, out) => expect(formatPhone(input)).toBe(out));
  it('leaves anything else as given', () => {
    expect(formatPhone('12345')).toBe('12345');
    expect(formatPhone(undefined)).toBe('');
  });
});

describe('plural', () => {
  it('uses the singular only for exactly one', () => {
    expect(plural(1, 'job')).toBe('1 job');
    expect(plural(0, 'job')).toBe('0 jobs');
    expect(plural(3, 'review')).toBe('3 reviews');
    expect(plural(1, 'person', 'people')).toBe('1 person');
    expect(plural(2, 'person', 'people')).toBe('2 people');
  });
});
