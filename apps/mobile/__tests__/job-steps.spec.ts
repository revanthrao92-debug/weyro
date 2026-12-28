import { isLocationLive, nextJobStep, reachedStatus } from '../src/utils/jobSteps';

const job = (status: string, category = 'REPAIR', deliveryMethod: string | null = null) => ({
  status,
  quotation: { deliveryMethod, request: { category } },
});

it('the position is shared on the way and while towing, never at the job or after it', () => {
  expect(isLocationLive(job('PROVIDER_EN_ROUTE'))).toBe(true);
  expect(isLocationLive(job('IN_PROGRESS', 'TOWING'))).toBe(true);
  for (const [status, category] of [['CONFIRMED', 'TOWING'], ['IN_PROGRESS', 'ROADSIDE'], ['IN_PROGRESS', 'REPAIR'], ['COMPLETED', 'TOWING'], ['CANCELLED', 'TOWING'], ['DISPUTED', 'TOWING']]) {
    expect(isLocationLive(job(status, category))).toBe(false);
  }
});

describe('nextJobStep', () => {
  it('on-site repair: on my way, then start, then complete (opens the job)', () => {
    expect(nextJobStep(job('CONFIRMED'))).toMatchObject({ title: 'On my way', next: 'PROVIDER_EN_ROUTE' });
    expect(nextJobStep(job('PROVIDER_EN_ROUTE'))).toMatchObject({ title: 'Start job', next: 'IN_PROGRESS' });
    expect(nextJobStep(job('IN_PROGRESS'))).toEqual({ label: 'Working on it', title: 'Complete job' });
  });
  it('drop-off repair skips "on the way"', () => {
    expect(nextJobStep(job('CONFIRMED', 'REPAIR', 'PICKUP'))).toMatchObject({ title: 'Start job', next: 'IN_PROGRESS' });
  });
  it('towing and roadside use their own words', () => {
    expect(nextJobStep(job('PROVIDER_EN_ROUTE', 'TOWING'))?.title).toBe('Start tow');
    expect(nextJobStep(job('IN_PROGRESS', 'TOWING'))?.title).toBe('Mark delivered');
    expect(nextJobStep(job('PROVIDER_EN_ROUTE', 'ROADSIDE'))?.title).toBe('Arrived on site');
  });
  it('finished jobs have no next step', () => {
    expect(nextJobStep(job('COMPLETED'))).toBeNull();
    expect(nextJobStep(job('CANCELLED'))).toBeNull();
  });
  it('a part request sold by a dealer: start packing, then mark delivered (opens the job)', () => {
    expect(nextJobStep(job('CONFIRMED', 'SPARE_PART'))).toEqual({ label: 'To pack', title: 'Start packing', next: 'IN_PROGRESS' });
    expect(nextJobStep(job('IN_PROGRESS', 'SPARE_PART'))).toEqual({ label: 'Packing', title: 'Mark delivered' });
  });
});

describe('reachedStatus', () => {
  it('is the status itself while the job is running or finished', () => {
    expect(reachedStatus({ status: 'PROVIDER_EN_ROUTE' })).toBe('PROVIDER_EN_ROUTE');
    expect(reachedStatus({ status: 'COMPLETED', startedAt: 'x', completedAt: 'x' })).toBe('COMPLETED');
  });
  it('a disputed or cancelled job keeps the steps it really finished', () => {
    expect(reachedStatus({ status: 'DISPUTED', startedAt: 'x', completedAt: 'x' })).toBe('COMPLETED');
    expect(reachedStatus({ status: 'DISPUTED', startedAt: 'x', completedAt: null })).toBe('IN_PROGRESS');
    expect(reachedStatus({ status: 'CANCELLED' })).toBe('CONFIRMED');
    expect(reachedStatus({ status: 'CANCELLED', providerLocationUpdatedAt: 'x' })).toBe('PROVIDER_EN_ROUTE');
  });
});
