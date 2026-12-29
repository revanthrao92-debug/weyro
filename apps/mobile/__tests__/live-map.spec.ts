import { liveMapText, sharingText } from '../src/utils/liveMap';

const now = Date.parse('2026-12-28T10:00:00Z');
const text = (minutesOld: number, over = {}) =>
  liveMapText('Banjara Motor Works', { towing: false, etaMinutes: 12, updatedAt: new Date(now - minutesOld * 60_000).toISOString(), now, ...over });

describe('liveMapText', () => {
  it('says how far away they are while the position is fresh', () => {
    expect(text(0)).toEqual({ title: 'About 12 min away', line: 'Updated just now. The time is an estimate.' });
    expect(text(4).line).toContain('4 min ago');
    expect(text(0, { towing: true }).title).toBe('About 12 min to the drop-off');
    expect(text(0, { etaMinutes: null })).toEqual({ title: 'On the way to you', line: 'Updated just now.' });
  });
  it('never gives an arrival time from an old position', () => {
    expect(text(5)).toEqual({ title: 'Last seen 5 min ago', line: 'Banjara Motor Works may be waiting somewhere, or have no signal.' });
    expect(text(600).title).toBe('Last seen over an hour ago');
  });
  it('copes with a phone clock that runs behind', () => {
    expect(text(-3).line).toContain('just now');
  });
});

describe('sharingText (garage page)', () => {
  it('does not say the customer sees them before a position reached the server', () => {
    expect(sharingText(null, now)).toContain('Finding your position');
    expect(sharingText(null, now)).toContain("can't see you yet");
  });
  it('says when the last position was sent', () => {
    expect(sharingText(new Date(now - 3 * 60_000).toISOString(), now)).toContain('Last sent 3 min ago');
  });
  it('does not pass off an old position as working', () => {
    const old = sharingText(new Date(now - 40 * 60_000).toISOString(), now);
    expect(old).toContain('where you were 40 min ago');
    expect(old).not.toContain('can follow you');
  });
});
