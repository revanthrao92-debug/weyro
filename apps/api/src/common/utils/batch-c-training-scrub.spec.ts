import { scrubTrainingText, TRAINING_TEXT_CLEANER_VERSION } from '@weyro/api-contracts';

/** Audit #45: addresses typed without a label and landline numbers must not survive the cleaner. */
describe('scrubTrainingText unlabelled addresses and landlines (audit #45)', () => {
  it('removes an unlabelled street address', () => {
    const cleaned = scrubTrainingText(
      'Brake noise. Flat 4B, Sai Krupa Apartments, 3rd floor, Road 12, Madhapur',
      [],
    )!;
    expect(cleaned).not.toMatch(/Flat 4B/i);
    expect(cleaned).not.toMatch(/Sai Krupa Apartments/i);
    expect(cleaned).not.toMatch(/3rd floor/i);
    expect(cleaned).not.toMatch(/Road 12/i);
    expect(cleaned).toMatch(/Brake noise/); // the problem itself survives
  });

  it('keeps "flat tyre" (no house number)', () => {
    const cleaned = scrubTrainingText('Got a flat tyre on the highway near the toll plaza', [])!;
    expect(cleaned).toMatch(/flat tyre/i);
  });

  it('removes landline numbers', () => {
    const cleaned = scrubTrainingText('Call the garage on 040-23456789 or 011 2345 6789', [])!;
    expect(cleaned).not.toMatch(/23456789/);
    expect(cleaned).not.toMatch(/2345 6789/);
    expect(cleaned).toMatch(/\[phone\]/);
  });

  it('bumps the cleaner version so stored text gets re-cleaned', () => {
    expect(TRAINING_TEXT_CLEANER_VERSION).toBe(4);
  });

  // Review 2026-12-15: Hyderabad formats, and ordinary repair text must survive.
  it('scrubs Hyderabad door numbers and "Road No." addresses', () => {
    const out = scrubTrainingText('H.No 8-2-293/82/A, Road No. 10, Banjara Hills. Flat 302, Plot 8-2-17') ?? '';
    for (const leak of ['8-2-293', '82/A', 'Road No. 10', '302', '8-2-17']) expect(out).not.toContain(leak);
    expect(out).toContain('[address]');
  });

  it('leaves repair text with small numbers alone', () => {
    expect(scrubTrainingText('Got a flat 2 times this week')).toBe('Got a flat 2 times this week');
    expect(scrubTrainingText('car pulls left on the road 2 days now')).toBe('car pulls left on the road 2 days now');
    expect(scrubTrainingText('Flat tyre on a rough road')).toBe('Flat tyre on a rough road');
  });
});
