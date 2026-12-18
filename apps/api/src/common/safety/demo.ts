import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';

/**
 * Audit #21: store-review / test accounts (`User.isDemo`) and real accounts live in separate
 * worlds. A demo garage never sees or quotes a real customer's request, demo parts never show in
 * the real catalogue, and so on, so the review accounts can sit on production safely.
 */
export async function isDemoUser(
  prisma: Pick<PrismaService, 'user'>,
  userId?: string | null,
): Promise<boolean> {
  if (!userId) return false; // signed-out browsing is the real world
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isDemo: true } });
  return user?.isDemo ?? false;
}

/** Refuse when one side is a demo account and the other is real. Same message as "not found". */
export async function assertSameWorld(
  prisma: Pick<PrismaService, 'user'>,
  userIdA: string | null | undefined,
  userIdB: string | null | undefined,
  what = 'This',
): Promise<void> {
  const [a, b] = await Promise.all([isDemoUser(prisma, userIdA), isDemoUser(prisma, userIdB)]);
  if (a !== b) {
    throw new ForbiddenException(`${what} isn't available.`);
  }
}
