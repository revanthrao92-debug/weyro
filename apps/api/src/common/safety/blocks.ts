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
