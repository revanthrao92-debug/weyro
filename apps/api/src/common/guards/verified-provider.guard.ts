import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthUserPayload } from '../types/auth-user-payload.type';

/**
 * Enforces provider verification against the database rather than the JWT
 * claim, so admin verification/suspension takes effect immediately.
 */
@Injectable()
export class VerifiedProviderGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user: AuthUserPayload | undefined = request.user;

    if (!user) {
      throw new ForbiddenException('Authentication required');
    }

    if (user.role === 'ADMIN') {
      return true;
    }

    if (!user.providerProfileId) {
      throw new ForbiddenException('Provider profile required');
    }

    const provider = await this.prisma.providerProfile.findUnique({
      where: { id: user.providerProfileId },
      select: { verificationStatus: true },
    });

    if (provider?.verificationStatus !== 'VERIFIED') {
      throw new ForbiddenException(
        'Only verified providers can perform this action',
      );
    }

    return true;
  }
}

export const SUSPENDED_MESSAGE =
  'Your business account is suspended, so this action is blocked. Contact Weyro support.';

/**
 * Suspension policy: a suspended business may still log in (BOTH accounts keep their customer side,
 * and the business can see its status), but every business action that reaches customers is refused.
 * Cancelling stays allowed because it refunds the customer. Read from the database on every call, so
 * it applies at once on every replica, with or without Redis, and to already-issued tokens.
 */
export async function assertProviderNotSuspended(
  prisma: Pick<PrismaService, 'providerProfile'>,
  providerProfileId: string,
): Promise<void> {
  const provider = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { verificationStatus: true },
  });
  if (provider?.verificationStatus === 'SUSPENDED') {
    throw new ForbiddenException(SUSPENDED_MESSAGE);
  }
}

/** H2: shown instead of customer details to a suspended business. */
export const HIDDEN_WHILE_SUSPENDED = 'Hidden while your business is suspended';

/** H2: a suspended business keeps its job list (to cancel and refund) but no customer details. */
export async function isProviderSuspended(
  prisma: Pick<PrismaService, 'providerProfile'>,
  providerProfileId?: string | null,
): Promise<boolean> {
  if (!providerProfileId) return false;
  const provider = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { verificationStatus: true },
  });
  return provider?.verificationStatus === 'SUSPENDED';
}
