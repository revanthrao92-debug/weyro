import { lockUserSessions } from './session-lock';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type Redis from 'ioredis';
import { PrismaService } from '../../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { env } from '../../config/env.config';

/** How long the no-Redis fallback trusts a user's `isActive` before re-reading it. */
export const ACTIVE_CACHE_TTL_MS = 60_000;

const REVOKED_PREFIX = 'user:revoked:';
const FAMILY_PREFIX = 'family:revoked:';

function durationSeconds(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value);
  if (!match) return 15 * 60;
  const unit: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
  return Number(match[1]) * unit[match[2]];
}

/**
 * M10: access tokens are stateless JWTs, so suspending a user would otherwise
 * leave their token working until it expires. This service lets us cut it off:
 *
 *  - revokeUser() writes `user:revoked:<userId>` (value = revocation time, TTL =
 *    the access-token lifetime, after which every older token is dead anyway)
 *    and revokes all refresh tokens.
 *  - isRevoked() is what JwtAuthGuard asks. A token is refused when it was
 *    issued at or before the revocation time, so a fresh login afterwards works.
 *  - Without Redis, the guard falls back to the user's `isActive` flag, cached
 *    in memory for 60 seconds per instance.
 */
@Injectable()
export class SessionRevocationService {
  private readonly logger = new Logger(SessionRevocationService.name);
  private readonly accessTtlSeconds = durationSeconds(env.JWT_ACCESS_EXPIRES_IN);
  /** Revocations made by THIS process: immediate, and the only source if Redis is down. */
  private readonly localRevokedAt = new Map<string, { at: number; expires: number }>();
  private readonly activeCache = new Map<string, { active: boolean; validAfter: number | null; fetchedAt: number }>();
  /** Login families ended by THIS process (value = when the marker expires). */
  private readonly localRevokedFamilies = new Map<string, number>();
  private readonly familyCache = new Map<string, { live: boolean; fetchedAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  private redisReady(): boolean {
    return Boolean(this.redis && this.redis.status === 'ready');
  }

  /**
   * End the access tokens of ONE login (refresh-token family), not the user's other devices.
   * Used when a refresh token is replayed, refreshed twice at once, or signed out after a copy
   * rotated it. The caller revokes the family's refresh rows; this cuts the live access tokens,
   * which carry the family id as `fid`. Tokens minted before `fid` existed are not covered.
   */
  async revokeFamily(familyId: string): Promise<void> {
    this.localRevokedFamilies.set(familyId, Date.now() + this.accessTtlSeconds * 1000);
    // The device this login registered stops getting the account's notifications (audit #1).
    await this.prisma.pushToken.deleteMany({ where: { familyId } });
    if (this.redisReady()) {
      try {
        await this.redis!.set(`${FAMILY_PREFIX}${familyId}`, '1', 'EX', this.accessTtlSeconds);
      } catch (error) {
        this.logger.error(`Could not write family revocation marker to Redis: ${(error as Error).message}`);
      }
    }
  }

  private async isFamilyRevoked(familyId: string): Promise<boolean> {
    const expires = this.localRevokedFamilies.get(familyId);
    if (expires !== undefined) {
      if (expires > Date.now()) return true;
      this.localRevokedFamilies.delete(familyId);
    }
    if (this.redisReady()) {
      try {
        return (await this.redis!.exists(`${FAMILY_PREFIX}${familyId}`)) === 1;
      } catch {
        // fall through to the database (audit #17): with Redis down, other replicas see a
        // revocation within the 60 s cache below
      }
    }
    return !(await this.familyLive(familyId));
  }

  /** Cached (60 s) database read: does this login still have a live refresh token? */
  private async familyLive(familyId: string): Promise<boolean> {
    const cached = this.familyCache.get(familyId);
    if (cached && Date.now() - cached.fetchedAt < ACTIVE_CACHE_TTL_MS) return cached.live;
    const live = (await this.prisma.refreshToken.count({ where: { familyId, revokedAt: null } })) > 0;
    this.familyCache.set(familyId, { live, fetchedAt: Date.now() });
    if (this.familyCache.size > 10_000) this.familyCache.clear();
    return live;
  }

  /**
   * A token that says ADMIN is only honoured while the database agrees (role, active, not deleted),
   * so a demoted admin loses every admin path at once, not when the 15-min token expires.
   */
  async isStillAdmin(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, isActive: true, deletedAt: true, totpEnabledAt: true },
    });
    // totpEnabledAt: resetting the authenticator (`db:admin-totp`) clears it, so every admin session
    // stops at once until the new code is accepted at login (lifecycle #3; a credential change ends
    // existing sessions).
    return user?.role === 'ADMIN' && user.isActive && !user.deletedAt && user.totpEnabledAt !== null;
  }

  /** Cut off every live session of a user (suspension / deactivation). */
  async revokeUser(userId: string): Promise<void> {
    const nowSeconds = Math.floor(Date.now() / 1000);

    this.localRevokedAt.set(userId, {
      at: nowSeconds,
      expires: Date.now() + this.accessTtlSeconds * 1000,
    });
    this.activeCache.delete(userId);

    if (this.redisReady()) {
      try {
        await this.redis!.set(
          `${REVOKED_PREFIX}${userId}`,
          String(nowSeconds),
          'EX',
          this.accessTtlSeconds,
        );
      } catch (error) {
        this.logger.error(
          `Could not write revocation marker for user ${userId} to Redis: ${(error as Error).message}`,
        );
      }
    }

    // One transaction under the per-user lock (lifecycle #7): refresh rows, the database copy of the
    // marker (read when Redis is down, #17) and the account's devices' push tokens (#1) change together.
    await this.prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, userId);
      await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.user.updateMany({ where: { id: userId }, data: { tokensValidAfter: new Date(nowSeconds * 1000) } });
      await tx.pushToken.deleteMany({ where: { userId } });
    });
    this.logger.warn(`Revoked all sessions for user ${userId}`);
  }

  /**
   * Should a token issued at `issuedAt` (JWT `iat`, seconds) for `userId` be
   * refused right now?
   */
  async isRevoked(userId: string, issuedAt?: number, familyId?: string): Promise<boolean> {
    if (familyId && (await this.isFamilyRevoked(familyId))) return true;
    const local = this.localRevokedAt.get(userId);
    if (local) {
      if (local.expires < Date.now()) {
        this.localRevokedAt.delete(userId);
      } else if (issuedAt === undefined || issuedAt <= local.at) {
        return true;
      }
    }

    if (this.redisReady()) {
      try {
        const value = await this.redis!.get(`${REVOKED_PREFIX}${userId}`);
        if (value === null) return false;
        const revokedAt = Number(value);
        return issuedAt === undefined || !Number.isFinite(revokedAt) || issuedAt <= revokedAt;
      } catch (error) {
        this.logger.warn(
          `Redis revocation lookup failed, falling back to isActive cache: ${(error as Error).message}`,
        );
      }
    }

    const state = await this.userState(userId);
    if (!state.active) return true;
    // Database copy of the marker: same rule as Redis, a token issued at or before it is refused.
    return state.validAfter !== null && (issuedAt === undefined || issuedAt <= state.validAfter);
  }

  /**
   * Cached (60 s) read for the no-Redis fallback: `isActive && not deleted`, and the database copy
   * of the revocation marker (seconds, or null). revokeUser drops this process's cache entry.
   */
  private async userState(userId: string): Promise<{ active: boolean; validAfter: number | null }> {
    const cached = this.activeCache.get(userId);
    if (cached && Date.now() - cached.fetchedAt < ACTIVE_CACHE_TTL_MS) {
      return cached;
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true, deletedAt: true, tokensValidAfter: true },
    });
    // An unknown user id is not "revoked" here — authorization elsewhere handles it.
    const state = {
      active: user ? user.isActive && !user.deletedAt : true,
      validAfter: user?.tokensValidAfter ? Math.floor(user.tokensValidAfter.getTime() / 1000) : null,
      fetchedAt: Date.now(),
    };
    this.activeCache.set(userId, state);

    if (this.activeCache.size > 10_000) {
      const cutoff = Date.now() - ACTIVE_CACHE_TTL_MS;
      for (const [id, entry] of this.activeCache) {
        if (entry.fetchedAt < cutoff) this.activeCache.delete(id);
      }
    }
    return state;
  }
}
