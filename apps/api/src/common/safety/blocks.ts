import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';

/** Store rule (Apple 1.2): true if either user has blocked the other. Blocks stop all contact both ways. */
export async function isBlockedEitherWay(
  prisma: Pick<PrismaService, 'userBlock'>,
  userA: string,
  userB: string,
): Promise<boolean> {
  if (!userA || !userB || userA === userB) return false;
  const found = await prisma.userBlock.findFirst({
    where: {
      OR: [
        { blockerId: userA, blockedId: userB },
        { blockerId: userB, blockedId: userA },
      ],
    },
    select: { id: true },
  });
  return Boolean(found);
}

export const BLOCKED_MESSAGE = "You can't contact this person.";

/** One lock per pair, the same either way round. */
export const blockPairKey = (userA: string, userB: string) => `block:${[userA, userB].sort().join(':')}`;

/**
 * Audit #21: the block check for a write, inside the write's own transaction. It waits for a block
 * of the same pair being saved (SafetyService.block holds this lock), so a message, quote or thread
 * can never land just after a block. The lock ends with the transaction.
 */
export async function assertNotBlockedInTx(
  tx: Prisma.TransactionClient,
  userA: string,
  userB: string,
): Promise<void> {
  if (!userA || !userB || userA === userB) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${blockPairKey(userA, userB)}))`;
  if (await isBlockedEitherWay(tx, userA, userB)) throw new ForbiddenException(BLOCKED_MESSAGE);
}
