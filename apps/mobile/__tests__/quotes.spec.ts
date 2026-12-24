import { durationLabel, quoteMarkersFor, quoteModeFor, quotePlace, startingDelivery, readyBy, sortQuotes, timeLeft, warrantyLabel } from '../src/utils/quotes';

const q = (id: string, totalCost: number, avgRating?: number) => ({ id, totalCost, provider: { avgRating } });

describe('quoteMarkersFor', () => {
  it('marks nothing for a single quote', () => {
    expect(quoteMarkersFor([q('a', 1000, 4.5)])).toEqual({});
  });

  it('marks the cheapest and the best-rated separately', () => {
    expect(quoteMarkersFor([q('a', 1500, 4.9), q('b', 900, 4.1), q('c', 1200, 3.8)])).toEqual({
      b: 'Cheapest',
      a: 'Best rated',
    });
  });

  it('combines both on one quote, and skips "best rated" when nobody has a rating', () => {
    expect(quoteMarkersFor([q('a', 800, 4.8), q('b', 900, 4.0)])).toEqual({ a: 'Cheapest and best rated' });
    expect(quoteMarkersFor([q('a', 800), q('b', 900)])).toEqual({ a: 'Cheapest' });
  });

  it('ignores quotes that can no longer be accepted', () => {
    const expired = { ...q('x', 100, 5), status: 'EXPIRED' };
    expect(quoteMarkersFor([expired, { ...q('a', 900, 4), status: 'PENDING' }, { ...q('b', 1200, 4.5), status: 'PENDING' }])).toEqual({
      a: 'Cheapest',
      b: 'Best rated',
    });
  });

  it('compares string amounts from the API as numbers', () => {
    expect(quoteMarkersFor([q('a', '1500' as unknown as number), q('b', '999' as unknown as number)])).toEqual({ b: 'Cheapest' });
  });

  it('adds "Ready soonest" when at least two quotes give a time', () => {
    const t = (id: string, cost: number, startsAt: string, durationHours: number) => ({ id, totalCost: cost, startsAt, durationHours });
    expect(
      quoteMarkersFor([t('a', 900, '2026-11-26T04:00:00Z', 48), t('b', 1200, '2026-11-26T04:00:00Z', 4)]),
    ).toEqual({ a: 'Cheapest', b: 'Ready soonest' });
    expect(quoteMarkersFor([t('a', 900, '2026-11-26T04:00:00Z', 4), t('b', 1200, '2026-11-27T04:00:00Z', 4)])).toEqual({
      a: 'Cheapest and ready soonest',
    });
  });
});

describe('quote time and sorting', () => {
  const q = (id: string, totalCost: number, startsAt: string | null, durationHours: number | null, avgRating = 0) => ({
    id,
    totalCost,
    startsAt,
    durationHours,
    provider: { avgRating },
  });
  const a = q('a', 1500, '2026-11-26T04:00:00Z', 4, 4.9); // ready 26 Nov 08:00 UTC
  const b = q('b', 900, '2026-11-27T04:00:00Z', 48, 4.1); // ready 29 Nov
  const c = q('c', 1100, null, null, 3.8); // old free-text quote

  it('works out ready-by from start + duration, and nothing for old quotes', () => {
    expect(readyBy(a)?.toISOString()).toBe('2026-11-26T08:00:00.000Z');
    expect(readyBy(c)).toBeNull();
  });

  it('sorts by cheapest, soonest (old quotes last) and best rated', () => {
    expect(sortQuotes([a, b, c], 'cheapest').map((x) => x.id)).toEqual(['b', 'c', 'a']);
    expect(sortQuotes([c, b, a], 'soonest').map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(sortQuotes([b, c, a], 'rated').map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('labels durations plainly', () => {
    expect(durationLabel(2)).toBe('2 hours');
    expect(durationLabel(24)).toBe('1 day');
    expect(durationLabel(72)).toBe('3 days');
    expect(durationLabel(168)).toBe('1 week');
  });

  it('says how long quotes stay open, in days once it is over 2 days', () => {
    const now = Date.parse('2026-11-25T00:00:00Z');
    const at = (h: number) => new Date(now + h * 3_600_000).toISOString();
    expect(timeLeft(at(139), now)).toBe('5 more days');
    expect(timeLeft(at(23.5), now)).toBe('23 more hours');
    expect(timeLeft(at(0.5), now)).toBe('30 more minutes');
    expect(timeLeft(at(-1), now)).toBeNull();
    expect(timeLeft(null, now)).toBeNull();
  });
});

describe('quoteModeFor', () => {
  it('picks the form by the kind of work, so a detailing studio never gets the spare-parts form', () => {
    expect(quoteModeFor('DETAILING')).toBe('service');
    expect(quoteModeFor('REPAIR')).toBe('service');
    expect(quoteModeFor('MAINTENANCE')).toBe('service');
    expect(quoteModeFor('INSPECTION')).toBe('service');
    expect(quoteModeFor('SPARE_PART')).toBe('parts');
    expect(quoteModeFor('TOWING')).toBe('towing');
    expect(quoteModeFor('ROADSIDE')).toBe('roadside');
  });
});

describe('warrantyLabel', () => {
  it('says what the business said, and nothing for a tow', () => {
    expect(warrantyLabel(30, 'REPAIR')).toBe('30 days warranty');
    expect(warrantyLabel(1, 'REPAIR')).toBe('1 day warranty');
    expect(warrantyLabel(0, 'REPAIR')).toBe('No warranty');
    // Tow quotes saved before the fix still hold 30.
    expect(warrantyLabel(30, 'TOWING')).toBeNull();
  });
});

describe('quotePlace', () => {
  it('says who travels', () => {
    expect(quotePlace('PICKUP', 'REPAIR', 'WORKSHOP_VISIT')).toEqual({ text: 'You take the car to them', differs: null });
    expect(quotePlace('ON_SITE_FITMENT', 'DETAILING', 'ON_SITE')?.text).toBe('They come to you');
    expect(quotePlace('DOORSTEP_DELIVERY', 'REPAIR', 'WORKSHOP_VISIT')?.text).toBe('They pick up the car and bring it back');
    expect(quotePlace('PICKUP', 'SPARE_PART', 'WORKSHOP_VISIT')?.text).toBe('You collect the part from them');
    expect(quotePlace('PARTS_COURIER', 'SPARE_PART', 'PARTS_SHIPPING')?.text).toBe('Sent to you by courier');
  });

  it('warns when the customer asked for a visit or delivery and would have to travel', () => {
    expect(quotePlace('PICKUP', 'REPAIR', 'ON_SITE')?.differs).toBe('You asked for a visit at your place.');
    expect(quotePlace('PICKUP', 'SPARE_PART', 'PARTS_SHIPPING')?.differs).toBe('You asked for delivery.');
    expect(quotePlace('DOORSTEP_DELIVERY', 'REPAIR', 'ON_SITE')?.differs).toBeNull();
  });

  it('says nothing when it is not known or does not apply', () => {
    expect(quotePlace(null, 'REPAIR', 'ON_SITE')).toBeNull();
    expect(quotePlace('DOORSTEP_DELIVERY', 'TOWING', 'TOW_TO_GARAGE')).toBeNull();
    expect(quotePlace('ON_SITE_FITMENT', 'ROADSIDE', 'ON_SITE')).toBeNull();
    expect(quotePlace('PARTS_COURIER', 'DETAILING', 'ON_SITE')).toBeNull();
  });
});

describe('startingDelivery', () => {
  it('starts from what the customer asked for, not always drop-off', () => {
    expect(startingDelivery('service', undefined, 'ON_SITE')).toBe('ON_SITE_FITMENT');
    expect(startingDelivery('service', undefined, 'WORKSHOP_VISIT')).toBe('PICKUP');
    expect(startingDelivery('parts', undefined, 'WORKSHOP_VISIT')).toBe('PICKUP');
    expect(startingDelivery('parts', undefined, 'PARTS_SHIPPING')).toBe('PARTS_COURIER');
    expect(startingDelivery('roadside', undefined, 'ON_SITE')).toBe('ON_SITE_FITMENT');
  });

  it('keeps the saved choice when editing, unless this form does not have it', () => {
    expect(startingDelivery('service', 'DOORSTEP_DELIVERY', 'ON_SITE')).toBe('DOORSTEP_DELIVERY');
    expect(startingDelivery('service', 'PARTS_COURIER', 'ON_SITE')).toBe('ON_SITE_FITMENT');
  });
});
