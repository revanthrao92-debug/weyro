/**
 * What a provider does next on a job, by its status and kind. Drop-off repairs
 * (the customer brings the car in) skip "on the way"; towing and roadside use
 * their own words. Completing needs a confirmation and notes, so it has no
 * direct `next`: the list opens the job for it.
 */
export type JobLike = {
  status: string;
  quotation?: { deliveryMethod?: string | null; request?: { category?: string } | null } | null;
};

export type JobStep = { label: string; title: string; next?: string };

export function nextJobStep(job: JobLike): JobStep | null {
  const category = job.quotation?.request?.category ?? '';
  const isTowing = category === 'TOWING';
  const isRoadside = category === 'ROADSIDE';
  const isDropOff = !isTowing && !isRoadside && job.quotation?.deliveryMethod === 'PICKUP';
  // A dealer's accepted quote on a part request: pack it, then deliver it (no "on the way").
  if (category === 'SPARE_PART') {
    if (job.status === 'CONFIRMED') return { label: 'To pack', title: 'Start packing', next: 'IN_PROGRESS' };
    if (job.status === 'IN_PROGRESS') return { label: 'Packing', title: 'Mark delivered' };
    return null;
  }
  switch (job.status) {
    case 'CONFIRMED':
      return isDropOff
        ? { label: 'Booked', title: 'Start job', next: 'IN_PROGRESS' }
        : { label: 'Booked', title: 'On my way', next: 'PROVIDER_EN_ROUTE' };
    case 'PROVIDER_EN_ROUTE':
      return {
        label: 'On the way',
        title: isTowing ? 'Start tow' : isRoadside ? 'Arrived on site' : 'Start job',
        next: 'IN_PROGRESS',
      };
    case 'IN_PROGRESS':
      return { label: isTowing ? 'Towing' : isRoadside ? 'On site' : 'Working on it', title: isTowing ? 'Mark delivered' : 'Complete job' };
    default:
      return null;
  }
}

/**
 * On the way to the customer, or towing their car: the only time the business shares its position and
 * the customer sees the map. The server refuses it otherwise (booking-serializer.ts, same rule).
 */
export const isLocationLive = (job: JobLike): boolean =>
  job.status === 'PROVIDER_EN_ROUTE' ||
  (job.status === 'IN_PROGRESS' && job.quotation?.request?.category === 'TOWING');

/** The furthest step a job reached. A disputed or cancelled job keeps the steps it really finished. */
export function reachedStatus(job: {
  status: string;
  startedAt?: string | null;
  completedAt?: string | null;
  /** The only trace of "on the way"; empty when the business never shared its location. */
  providerLocationUpdatedAt?: string | null;
}): string {
  if (job.status !== 'DISPUTED' && job.status !== 'CANCELLED') return job.status;
  if (job.completedAt) return 'COMPLETED';
  if (job.startedAt) return 'IN_PROGRESS';
  return job.providerLocationUpdatedAt ? 'PROVIDER_EN_ROUTE' : 'CONFIRMED';
}
