/**
 * Idempotency keys must not pile up: the every-minute expiry job deletes keys past their
 * 24 h life and leaves live ones alone. Real database.
 * Excluded from `npm test`; run via `npm run test:e2e -w @weyro/api`.
 */
import { PrismaService } from '../prisma/prisma.service';
import { AdvisoryLockService } from '../prisma/advisory-lock.service';
import { ExpiryCronService } from '../modules/tasks/expiry-cron.service';

describe('Idempotency key pruning (real database)', () => {
  const suffix = `${Date.now()}`;
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.idempotencyKey.deleteMany({ where: { key: { startsWith: `prune-${suffix}` } } });
    await prisma.$disconnect();
  });

  it('deletes expired keys on each run and keeps live ones', async () => {
    const row = (name: string, expiresAt: Date) => ({
      key: `prune-${suffix}-${name}`,
      scope: 's',
      endpoint: '/x',
      method: 'POST',
      status: 'PROCESSED',
      responseStatus: 201,
      responseBody: { ok: true },
      expiresAt,
    });
    await prisma.idempotencyKey.createMany({
      data: [
        ...Array.from({ length: 30 }, (_, i) => row(`old${i}`, new Date(Date.now() - 60_000))),
        ...Array.from({ length: 5 }, (_, i) => row(`live${i}`, new Date(Date.now() + 86_400_000))),
      ],
    });
    const lock = new AdvisoryLockService(prisma);
    await new ExpiryCronService(prisma, lock).handleExpiration();
    await lock.onModuleDestroy();

    const left = await prisma.idempotencyKey.findMany({ where: { key: { startsWith: `prune-${suffix}` } } });
    expect(left.map((k) => k.key).sort()).toEqual(Array.from({ length: 5 }, (_, i) => `prune-${suffix}-live${i}`).sort());
  });
});
