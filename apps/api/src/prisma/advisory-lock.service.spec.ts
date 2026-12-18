import { AdvisoryLockService } from './advisory-lock.service';

/** Lifecycle audit #25: a stale run's release must not drop a lease a later run here just took. */
describe('AdvisoryLockService lease ownership', () => {
  let rows: { name: string; owner: string; expiresAt: Date }[];
  let locks: AdvisoryLockService;

  beforeEach(() => {
    rows = [];
    const prisma: any = {
      jobLock: {
        createMany: jest.fn(async ({ data }: any) => {
          if (rows.some((r) => r.name === data[0].name)) return { count: 0 };
          rows.push({ ...data[0] });
          return { count: 1 };
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const r = rows.find((x) => x.name === where.name && x.expiresAt < where.expiresAt.lt);
          if (!r) return { count: 0 };
          Object.assign(r, data);
          return { count: 1 };
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          const before = rows.length;
          rows = rows.filter((r) => !(r.name === where.name && r.owner === where.owner));
          return { count: before - rows.length };
        }),
      },
    };
    locks = new AdvisoryLockService(prisma);
  });

  it('a second run on the same instance waits while the first still holds the job, even past its lease', async () => {
    expect(await locks.tryLock('job', 1_000)).toBe(true);
    rows[0].expiresAt = new Date(Date.now() - 1); // the first run outlived its lease
    expect(await locks.tryLock('job', 1_000)).toBe(false);
    await locks.release('job');
    expect(rows).toHaveLength(0);
    expect(await locks.tryLock('job', 1_000)).toBe(true);
  });

  it('another replica\'s lease is never dropped by this instance\'s release', async () => {
    expect(await locks.tryLock('job', 1_000)).toBe(true);
    rows[0].owner = 'other-replica'; // expired and taken over elsewhere
    await locks.release('job');
    expect(rows).toEqual([expect.objectContaining({ owner: 'other-replica' })]);
  });
});
