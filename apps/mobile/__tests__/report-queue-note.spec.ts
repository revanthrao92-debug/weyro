import { reportQueueNote } from '../src/hooks/useSafety';

describe('admin report queue note (audit #22)', () => {
  it('says how many wait behind the oldest shown', () => {
    expect(reportQueueNote(100, 130)).toBe('Showing the oldest 100 of 130. Handle these to see the rest.');
  });

  it('says nothing when every open report is shown (or the server is older)', () => {
    expect(reportQueueNote(12, 12)).toBeNull();
    expect(reportQueueNote(12, undefined)).toBeNull();
  });
});
