import { NotificationsService } from './notifications.service';

/**
 * H4: push tokens cannot be stolen across users. The fake table enforces the unique index on
 * `token` like Postgres does (P2002), so the race between two users is decided by the database.
 */
/**
 * A push token belongs to the device: whoever is signed in on it owns it (lifecycle audit #8,
 * replacing H4's "first owner keeps it", which leaked the old account's pushes on a shared phone).
 * It also remembers the login that registered it (audit #1).
 */
describe('NotificationsService.registerPushToken', () => {
  const TOKEN = 'ExponentPushToken[aabbccddeeff0011223344]';
  let rows: Array<{ token: string; userId: string; familyId?: string | null; deviceOs?: string; updatedAt: Date }>;
  let service: NotificationsService;

  beforeEach(() => {
    rows = [];
    const matches = (where: any) => (r: any) =>
      (where.token === undefined || (typeof where.token === 'string' ? r.token === where.token : where.token.in.includes(r.token))) &&
      (where.userId === undefined || r.userId === where.userId);
    const prisma: any = {
      pushToken: {
        // Atomic on the unique token, like Postgres.
        upsert: jest.fn(async ({ where, update, create }: any) => {
          const row = rows.find((r) => r.token === where.token);
          if (row) return Object.assign(row, update, { updatedAt: new Date(Date.now() + rows.length) });
          const created = { ...create, updatedAt: new Date(Date.now() + rows.length) };
          rows.push(created);
          return created;
        }),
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

  it('registers a new token for the caller, tied to the login that registered it', async () => {
    const res: any = await service.registerPushToken('user-1', dto as any, 'fam-1');
    expect(res).toMatchObject({ token: TOKEN, userId: 'user-1', familyId: 'fam-1' });
  });

  it('re-registering by the same owner keeps the one binding', async () => {
    await service.registerPushToken('user-1', dto as any);
    await service.registerPushToken('user-1', { token: TOKEN, deviceOs: 'android' } as any);
    expect(rows).toEqual([expect.objectContaining({ userId: 'user-1', deviceOs: 'android' })]);
  });

  it('the next person signed in on a shared phone takes the token over (the old account stops getting pushes)', async () => {
    await service.registerPushToken('user-old', dto as any, 'fam-old');
    await service.registerPushToken('user-new', dto as any, 'fam-new');
    expect(rows).toEqual([expect.objectContaining({ userId: 'user-new', familyId: 'fam-new' })]);
  });

  it('two sign-ins registering the same token at once leave exactly one row', async () => {
    await Promise.all([
      service.registerPushToken('user-a', dto as any),
      service.registerPushToken('user-b', dto as any),
    ]);
    expect(rows).toHaveLength(1);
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
