import { NotificationsService } from './notifications.service';

/**
 * H4: push tokens cannot be stolen across users. The fake table enforces the unique index on
 * `token` like Postgres does (P2002), so the race between two users is decided by the database.
 */
describe('NotificationsService.registerPushToken – H4', () => {
  const TOKEN = 'ExponentPushToken[aabbccddeeff0011223344]';
  let rows: Array<{ token: string; userId: string; deviceOs?: string; updatedAt: Date }>;
  let service: NotificationsService;

  beforeEach(() => {
    rows = [];
    const matches = (where: any) => (r: any) =>
      (where.token === undefined || (typeof where.token === 'string' ? r.token === where.token : where.token.in.includes(r.token))) &&
      (where.userId === undefined || r.userId === where.userId);
    const prisma: any = {
      pushToken: {
        updateMany: jest.fn(async ({ where, data }: any) => {
          const hit = rows.filter(matches(where));
          hit.forEach((r) => Object.assign(r, data));
          return { count: hit.length };
        }),
        create: jest.fn(async ({ data }: any) => {
          await Promise.resolve(); // let a concurrent caller interleave
          if (rows.some((r) => r.token === data.token)) throw Object.assign(new Error('unique'), { code: 'P2002' });
          const row = { ...data, updatedAt: new Date(Date.now() + rows.length) };
          rows.push(row);
          return row;
        }),
        findUniqueOrThrow: jest.fn(async ({ where }: any) => rows.find((r) => r.token === where.token)),
        findMany: jest.fn(async ({ where, skip }: any) =>
          rows
            .filter(matches(where))
            .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
            .slice(skip ?? 0),
        ),
        deleteMany: jest.fn(async ({ where }: any) => {
          const before = rows.length;
          rows = rows.filter((r) => !matches(where)(r));
          return { count: before - rows.length };
        }),
      },
    };
    service = new NotificationsService(prisma);
  });

  const dto = { token: TOKEN, deviceOs: 'ios' };

  it('registers a new token for the caller', async () => {
    const res: any = await service.registerPushToken('user-1', dto as any);
    expect(res).toMatchObject({ token: TOKEN, userId: 'user-1' });
  });

  it('re-registering by the same owner keeps the one binding', async () => {
    await service.registerPushToken('user-1', dto as any);
    await service.registerPushToken('user-1', { token: TOKEN, deviceOs: 'android' } as any);
    expect(rows).toEqual([expect.objectContaining({ userId: 'user-1', deviceOs: 'android' })]);
  });

  it('ignores a cross-user claim of an existing token (no silent theft)', async () => {
    await service.registerPushToken('user-victim', dto as any);
    const res = await service.registerPushToken('user-attacker', dto as any);
    expect(res).toEqual({ status: 'ignored', reason: 'owned_by_other' });
    expect(rows).toEqual([expect.objectContaining({ userId: 'user-victim' })]);
  });

  it('two users registering the same token at once: exactly one wins, the other is ignored', async () => {
    const results = await Promise.all([
      service.registerPushToken('user-a', dto as any),
      service.registerPushToken('user-b', dto as any),
    ]);
    expect(rows).toHaveLength(1);
    expect(results.filter((r: any) => r.reason === 'owned_by_other')).toHaveLength(1);
  });

  it('caps tokens per user, dropping the oldest, and never touches other users', async () => {
    await service.registerPushToken('user-2', { token: 'ExponentPushToken[other]' } as any);
    for (let i = 0; i < 6; i += 1) {
      await service.registerPushToken('user-1', { token: `ExponentPushToken[t${i}]` } as any);
    }
    const mine = rows.filter((r) => r.userId === 'user-1').map((r) => r.token);
    expect(mine).toHaveLength(5);
    expect(mine).not.toContain('ExponentPushToken[t0]');
    expect(rows.some((r) => r.userId === 'user-2')).toBe(true);
  });
});
