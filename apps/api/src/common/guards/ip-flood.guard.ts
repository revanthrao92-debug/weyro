import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { ThrottlerException, ThrottlerStorage, getStorageToken } from '@nestjs/throttler';
import { env } from '../../config/env.config';

/** Requests per minute from one client IP, whatever the outcome (env IP_FLOOD_LIMIT_PER_MINUTE, default 3000; was 600, audit #40). Generous: Indian mobile carriers and office Wi-Fi put many users behind one IP; per-user limits still apply after login. */
export const ipFloodLimit = () => env.IP_FLOOD_LIMIT_PER_MINUTE;
const WINDOW_MS = 60_000;

/**
 * H4: runs BEFORE authentication, so requests that fail it (bad or forged tokens, a customer token
 * on /admin) are counted too. The per-user ThrottlerGuard still runs last for signed-in users.
 * Shares the throttler's storage (Redis, falling back to memory).
 */
@Injectable()
export class IpFloodGuard implements CanActivate {
  constructor(@Inject(getStorageToken()) private readonly storage: ThrottlerStorage) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (env.THROTTLE_DISABLED === 'true') return true;
    const request = context.switchToHttp().getRequest<{ ip?: string }>();
    const record = await this.storage.increment(
      `ip-flood:${request?.ip || 'unknown'}`,
      WINDOW_MS,
      ipFloodLimit(),
      WINDOW_MS,
      'ip-flood',
    );
    if (record.isBlocked) throw new ThrottlerException('Too many requests from your network. Please wait a minute.');
    return true;
  }
}
