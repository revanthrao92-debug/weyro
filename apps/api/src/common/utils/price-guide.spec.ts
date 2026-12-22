import {
  carSizeFor,
  choosePriceGuide,
  jobTypeForFormValue,
  JOB_TYPES,
  MIN_GARAGE_PRICE_LISTS,
  MIN_QUOTE_GARAGES,
  MIN_QUOTES,
  percentile,
  priceGuideFromPriceLists,
  priceGuideFromQuotes,
} from '@weyro/api-contracts';

/** docs/PRICE_SUGGESTIONS_PLAN.md: only real numbers, never shown from too little data. */
describe('price guide', () => {
  describe('car size from make and model', () => {
    it.each([
      ['Maruti Suzuki', 'Swift', 'HATCHBACK'],
      ['Maruti Suzuki', 'Swift Dzire', 'SEDAN'],
      ['Hyundai', 'Grand i10 Nios', 'HATCHBACK'],
      ['Hyundai', 'Creta', 'SUV'],
      ['Mahindra', 'XUV 700', 'SUV'],
      ['Toyota', 'Innova Hycross', 'MUV'],
      ['Honda', 'City', 'SEDAN'],
      ['BMW', '3 Series', 'LUXURY'],
      ['Mercedes-Benz', 'C-Class', 'LUXURY'],
    ])('%s %s is %s', (make, model, size) => {
      expect(carSizeFor(make, model)).toBe(size);
    });

    it('an unknown model gets no size (so no estimate), never a guess', () => {
      expect(carSizeFor('Tata', 'Nano Unknown 9000')).toBeNull();
      expect(carSizeFor(null, null)).toBeNull();
    });
  });

  describe('job types', () => {
    it('map the existing form answers, so customers get no new question', () => {
      expect(jobTypeForFormValue('MAINTENANCE', 'Oil & filter')).toBe('OIL_CHANGE');
      expect(jobTypeForFormValue('INSPECTION', 'Diagnostics')).toBe('DIAGNOSTIC_INSPECTION');
      expect(jobTypeForFormValue('MAINTENANCE', 'Diagnostics')).toBe('DIAGNOSTICS');
      expect(jobTypeForFormValue('DETAILING', 'Ceramic coating')).toBe('CERAMIC_COATING');
      expect(jobTypeForFormValue('MAINTENANCE', 'Other')).toBeNull();
      expect(jobTypeForFormValue('TOWING', 'Oil & filter')).toBeNull();
    });

    it('have unique ids', () => {
      expect(new Set(JOB_TYPES.map((j) => j.id)).size).toBe(JOB_TYPES.length);
    });
  });

  describe('estimate from garages\' price lists', () => {
    const list = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ providerId: `g${i}`, low: 1000 + i * 100, high: 1500 + i * 100 }));

    it(`needs at least ${MIN_GARAGE_PRICE_LISTS} different garages`, () => {
      expect(priceGuideFromPriceLists(list(MIN_GARAGE_PRICE_LISTS - 1))).toBeNull();
      // Two rows from the same garage still count once.
      expect(priceGuideFromPriceLists([...list(2), { providerId: 'g0', low: 900, high: 1400 }])).toBeNull();
      expect(priceGuideFromPriceLists(list(MIN_GARAGE_PRICE_LISTS))).not.toBeNull();
    });

    it('is the median low to the median high, rounded to ₹50, and says how many garages', () => {
      expect(priceGuideFromPriceLists(list(3))).toEqual({ low: 1100, high: 1600, basis: { kind: 'GARAGE_PRICE_LISTS', garages: 3 } });
    });

    it('one garage with an odd price list can\'t move it much', () => {
      const g = priceGuideFromPriceLists([...list(4), { providerId: 'odd', low: 50_000, high: 90_000 }]);
      expect(g!.high).toBeLessThan(2000);
    });

    it('ignores broken rows (zero, or high below low)', () => {
      expect(priceGuideFromPriceLists([...list(2), { providerId: 'bad', low: 2000, high: 1000 }])).toBeNull();
    });
  });

  describe('range from real quotes', () => {
    const quotes = (n: number, garages: number) =>
      Array.from({ length: n }, (_, i) => ({ providerId: `g${i % garages}`, total: 1000 + (i % 10) * 100 }));

    it(`needs ${MIN_QUOTES} quotes from ${MIN_QUOTE_GARAGES} garages`, () => {
      expect(priceGuideFromQuotes(quotes(MIN_QUOTES - 1, 6))).toBeNull();
      expect(priceGuideFromQuotes(quotes(MIN_QUOTES, MIN_QUOTE_GARAGES - 1))).toBeNull();
      expect(priceGuideFromQuotes(quotes(MIN_QUOTES, MIN_QUOTE_GARAGES))).not.toBeNull();
    });

    it('is the 25th to 75th percentile, with outliers above 5x the median dropped', () => {
      const rows = [...quotes(20, 5), { providerId: 'g0', total: 999_999 }];
      const g = priceGuideFromQuotes(rows)!;
      expect(g.basis).toEqual({ kind: 'WEYRO_QUOTES', quotes: 20, garages: 5 });
      expect(g.low).toBe(1200);
      expect(g.high).toBe(1700);
    });

    it('matches Postgres percentile_cont', () => {
      expect(percentile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75);
      expect(percentile([10], 0.75)).toBe(10);
    });
  });

  it('real quotes take over from price lists; with neither there is nothing', () => {
    const lists = [0, 1, 2].map((i) => ({ providerId: `g${i}`, low: 900, high: 1100 }));
    const enoughQuotes = Array.from({ length: 20 }, (_, i) => ({ providerId: `q${i % 5}`, total: 2000 }));
    expect(choosePriceGuide(enoughQuotes, lists)!.basis.kind).toBe('WEYRO_QUOTES');
    expect(choosePriceGuide(enoughQuotes.slice(0, 5), lists)!.basis.kind).toBe('GARAGE_PRICE_LISTS');
    expect(choosePriceGuide([], lists.slice(0, 2))).toBeNull();
  });
});
