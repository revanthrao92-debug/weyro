import { priceGuideText } from '../src/utils/priceGuide';

/** The price guide always says where its numbers come from, and that garages set their own prices. */
describe('price guide wording', () => {
  it('an estimate names the garages it comes from', () => {
    expect(priceGuideText({ low: 2000, high: 2600, basis: { kind: 'GARAGE_PRICE_LISTS', garages: 3 } })).toEqual({
      headline: 'Estimate: ₹2,000 – ₹2,600',
      source: 'From the price lists of 3 Hyderabad garages. Garages set their own prices.',
    });
  });

  it('a range from real quotes says how many quotes', () => {
    const t = priceGuideText({ low: 1300, high: 1700, basis: { kind: 'WEYRO_QUOTES', quotes: 42, garages: 7 } });
    expect(t.headline).toBe('Usually ₹1,300 – ₹1,700');
    expect(t.source).toContain('42 quotes');
    expect(t.source).toContain('Garages set their own prices');
  });
});
