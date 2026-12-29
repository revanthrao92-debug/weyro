/** A phone sends its position after every 100 m, at most every 45 seconds. Nothing for this long: parked, in traffic, or no signal. */
const LOST_AFTER_MIN = 5;

function age(updatedAt: string, now: number): { minutes: number; ago: string } {
  // A phone clock that runs behind must not give "in 2 minutes".
  const minutes = Math.max(0, Math.floor((now - new Date(updatedAt).getTime()) / 60_000));
  return { minutes, ago: minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : 'over an hour ago' };
}

/** What the garage reads while sharing: only what the server really has, never a hopeful "sharing". */
export function sharingText(updatedAt: string | null | undefined, now: number): string {
  if (!updatedAt) {
    return "Finding your position. The customer can't see you yet. If this takes long, check your internet, or go outside.";
  }
  const { minutes, ago } = age(updatedAt, now);
  return minutes >= LOST_AFTER_MIN
    ? `The customer sees where you were ${ago}. It updates when you move. If you are moving, check your location and internet.`
    : `The customer can follow you on a map. Last sent ${ago}. It updates as you move.`;
}

/** What the customer reads under the live map. The arrival time is only shown while it is fresh. */
export function liveMapText(
  who: string,
  { towing, etaMinutes, updatedAt, now }: { towing: boolean; etaMinutes?: number | null; updatedAt: string; now: number },
): { title: string; line: string } {
  const { minutes, ago } = age(updatedAt, now);
  if (minutes >= LOST_AFTER_MIN) {
    return { title: `Last seen ${ago}`, line: `${who} may be waiting somewhere, or have no signal.` };
  }
  const title = etaMinutes
    ? `About ${etaMinutes} min ${towing ? 'to the drop-off' : 'away'}`
    : towing ? 'Towing your car' : 'On the way to you';
  return { title, line: `Updated ${ago}.${etaMinutes ? ' The time is an estimate.' : ''}` };
}
