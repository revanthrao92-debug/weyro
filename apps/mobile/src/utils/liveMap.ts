/** A phone sends its position after every 100 m, at most every 45 seconds. Nothing for this long: parked, in traffic, or no signal. */
const LOST_AFTER_MIN = 5;

/** What the customer reads under the live map. The arrival time is only shown while it is fresh. */
export function liveMapText(
  who: string,
  { towing, etaMinutes, updatedAt, now }: { towing: boolean; etaMinutes?: number | null; updatedAt: string; now: number },
): { title: string; line: string } {
  // A phone clock that runs behind must not give "in 2 minutes".
  const minutes = Math.max(0, Math.floor((now - new Date(updatedAt).getTime()) / 60_000));
  const ago = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : 'over an hour ago';
  if (minutes >= LOST_AFTER_MIN) {
    return { title: `Last seen ${ago}`, line: `${who} may be waiting somewhere, or have no signal.` };
  }
  const title = etaMinutes
    ? `About ${etaMinutes} min ${towing ? 'to the drop-off' : 'away'}`
    : towing ? 'Towing your car' : 'On the way to you';
  return { title, line: `Updated ${ago}.${etaMinutes ? ' The time is an estimate.' : ''}` };
}
