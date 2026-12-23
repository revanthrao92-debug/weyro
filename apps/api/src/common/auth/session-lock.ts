import type { PrismaService } from '../../prisma/prisma.service';

/**
 * One lock per user for every change to their sessions (rotation, logout, reset, reuse detection,
 * suspension), so a refresh can never slip a new token past a revocation running at the same
 * moment (lifecycle audit #7; the serialized-refresh pattern Auth0/Okta use). Held until the
 * surrounding transaction ends. Call it first inside the transaction.
 */
export async function lockUserSessions(
  tx: { $executeRaw: PrismaService['$executeRaw'] },
  userId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sessions:${userId}`}))`;
}
