import { lockUserSessions } from '../../common/auth/session-lock';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { LoginDto, RegisterDto, ResetPasswordDto } from './dto/auth.dto';
import { SendOtpDto, VerifyOtpDto } from './dto/otp.dto';
import { normalizePhone } from '@weyro/validation';
import { env } from '../../config/env.config';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { buildSmsGateway, SmsGateway } from './sms.gateway';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { maskPhone } from './sms.gateway';
import { verifyTotp } from '../../common/auth/totp';
import { SessionRevocationService } from '../../common/auth/session-revocation.service';

/**
 * bcrypt cost for new and upgraded password hashes. 10 (~50 ms of a core) instead of 12 (~200 ms):
 * login was bcrypt-bound, ~2/s on a 0.5 vCPU task (docs/LOAD_TEST.md). Trade-off: an offline
 * attacker with a leaked hash table also guesses 4x faster; 10 is still OWASP's minimum for bcrypt.
 * Older cost-12 hashes are re-hashed at this cost on the user's next successful login.
 */
export const BCRYPT_COST = 10;

/** Fixed word in OTP abuse alerts; a CloudWatch metric filter on it emails the team (env-stack). */
export const OTP_ALERT_MARKER = 'OTP_ABUSE_ALERT';
/** Logged on every failed password login (CloudWatch alarm on spikes). */
export const LOGIN_FAILED_MARKER = 'LOGIN_FAILED';
/** Logged on every successful admin login (CloudWatch emails it). */
export const ADMIN_LOGIN_MARKER = 'ADMIN_LOGIN';
/**
 * Wrong passwords allowed per email/phone AND network in LOGIN_LOCK_SECONDS before that network is
 * refused (OWASP: count per account+source, so a stranger can't lock the owner out, lifecycle #14).
 */
export const LOGIN_MAX_FAILURES = 10;
/** Ceiling per email/phone across all networks: bounds spread-out guessing. */
export const LOGIN_MAX_FAILURES_PER_ACCOUNT = 100;
export const LOGIN_LOCK_SECONDS = 15 * 60;

/** Email or phone for logs: enough to recognise, not enough to reuse. */
export function maskIdentifier(term: string): string {
  if (term.includes('@')) {
    const [name, domain] = term.split('@');
    return `${name.slice(0, 1)}***@${domain}`;
  }
  return maskPhone(term);
}

// Pre-computed hash (of a random string) at BCRYPT_COST: an unknown user costs the same as a known one.
const DUMMY_HASH =
  '$2b$10$WYUiXmXzP2zi.kvJpIJkG.vAukGHgUBx9SvAtZqC6tUIOVO1P8aPm';


/** Who asked for a code, without storing the IP itself: sha256 of it, first 16 hex characters. */
export function otpRequester(ip?: string): string {
  return crypto.createHash('sha256').update(ip || 'unknown').digest('hex').slice(0, 16);
}

/** Login failure counters: per identifier on one network, and per identifier overall. */
type LoginLock = { pair: string; id: string };
/** "First Last" for the admin's ID check; null when a name is missing (RegisterSchema then fills in Customer / User). */
function ownerNameOf({ firstName, lastName }: Pick<RegisterDto, 'firstName' | 'lastName'>): string | null {
  const [first, last] = [firstName?.trim(), lastName?.trim()];
  return !first || !last || first === 'Customer' || last === 'User' ? null : `${first} ${last}`;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly smsGateway: SmsGateway;

  /** H5: OTP send limits. */
  private static readonly OTP_RESEND_COOLDOWN_SECONDS = 30;
  /** Codes one requester may ask for one number per 24 h (audit #27: per requester, not per number). */
  private static readonly OTP_MAX_SENDS_PER_DAY = 5;
  /**
   * Ceiling per number across all requesters per 24 h, so many requesters can't flood one phone.
   * Registered numbers get more room (lifecycle #11): SMS-pumping fraud mostly targets random or
   * premium numbers, not your users, so a stranger needs 8+ networks to block a real customer.
   */
  private static readonly OTP_MAX_SENDS_PER_PHONE_PER_DAY = 15;
  private static readonly OTP_MAX_SENDS_PER_KNOWN_PHONE_PER_DAY = 40;

  /** M2: per-phone verify throttle (in-memory sliding window, per instance). */
  private static readonly VERIFY_WINDOW_MS = 60_000;
  private static readonly VERIFY_MAX_PER_WINDOW = 10;
  private static readonly VERIFY_MAX_PER_PHONE_WINDOW = 30;
  private readonly verifyAttemptsByPhone = new Map<string, number[]>();
  /** Fallback per-IP send counts when Redis is not available. */
  private readonly otpSendsByIp = new Map<string, { hour: number; count: number }>();
  private readonly alertsSent = new Set<string>();
  /** Fallback failed-login counts when Redis is not available. */
  private readonly loginFailuresLocal = new Map<string, { count: number; until: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    @Optional()
    @Inject(REDIS_CLIENT)
    private readonly redis?: Redis,
    @Optional() private readonly revocation?: SessionRevocationService,
  ) {
    this.smsGateway = buildSmsGateway();
    // Fail fast when a real provider is selected without its credentials.
    (
      this.smsGateway as SmsGateway & { assertConfigured?: () => void }
    ).assertConfigured?.();
  }

  /** HMAC-SHA256 hash of an OTP — codes are never stored or compared in plaintext. */
  private hashOtp(phone: string, code: string): string {
    return crypto
      .createHmac('sha256', env.OTP_HASH_SECRET)
      .update(`${phone}:${code}`)
      .digest('hex');
  }

  /** Constant-time comparison of the received code against the stored hash. */
  private otpMatches(phone: string, code: string, storedHash: string): boolean {
    const candidate = this.hashOtp(phone, code);
    const a = Buffer.from(candidate, 'utf8');
    const b = Buffer.from(storedHash, 'utf8');
    if (a.length !== b.length) return false; // length mismatch → invalid
    return crypto.timingSafeEqual(a, b);
  }

  /**
   * H1: consume a `register`-purpose OTP for password sign-up. Same guarantees
   * as verifyOtp: atomic attempt ceiling, constant-time hash compare, and the
   * code can be used exactly once.
   */
  private async consumeRegisterOtp(phone: string, code: string, ip?: string): Promise<void> {
    await this.assertPhoneVerifyAllowance(phone, ip);

    const otp = await this.prisma.oTP.findUnique({ where: { phone } });
    if (
      !otp ||
      otp.verifiedAt ||
      otp.purpose !== 'register' ||
      otp.expiresAt < new Date()
    ) {
      throw new BadRequestException(
        'Verify your phone number with a valid OTP before registering',
      );
    }

    const gate = await this.prisma.oTP.updateMany({
      where: { phone, verifiedAt: null, attempts: { lt: otp.maxAttempts } },
      data: { attempts: { increment: 1 } },
    });
    if (gate.count === 0) {
      await this.prisma.oTP.deleteMany({ where: { phone, verifiedAt: null } });
      throw new BadRequestException('Maximum OTP verification attempts exceeded');
    }

    if (!this.otpMatches(phone, code, otp.code)) {
      throw new BadRequestException('Invalid OTP code');
    }

    const claimed = await this.prisma.oTP.updateMany({
      where: { phone, verifiedAt: null },
      data: { verifiedAt: new Date() },
    });
    if (claimed.count === 0) {
      throw new BadRequestException('OTP has already been used');
    }
  }

  async register(dto: RegisterDto, ip?: string) {
    const email = dto.email.trim().toLowerCase();
    // dto.phone is already E.164 (shared phoneSchema).
    const phone = dto.phone.trim();

    if (
      (dto.role === 'PROVIDER' || dto.role === 'BOTH') &&
      (dto.latitude === undefined || dto.longitude === undefined)
    ) {
      throw new BadRequestException(
        'Provider registration requires latitude and longitude',
      );
    }

    // H1: the caller must prove they own this phone before an account (and a
    // password) can be bound to it — otherwise anyone could pre-register a
    // victim's number and keep a live password/session on it.
    // H9: and only THEN is anything said about existing accounts, with one message for both
    // email and phone, so sign-up can't be used to check who uses Weyro.
    await this.consumeRegisterOtp(phone, dto.otpCode, ip);

    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [{ email }, { phone }],
      },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException(
        'An account with this email or phone number already exists. Log in instead, or reset your password.',
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_COST);

    const user = await this.prisma.user.create({
      data: {
        email,
        phone,
        passwordHash,
        phoneVerified: true,
        role: dto.role,
        customerProfile:
          dto.role === 'CUSTOMER' || dto.role === 'BOTH'
            ? {
                create: {
                  firstName: dto.firstName || 'Customer',
                  lastName: dto.lastName || 'User',
                },
              }
            : undefined,
        providerProfile:
          dto.role === 'PROVIDER' || dto.role === 'BOTH'
            ? {
                create: {
                  businessName: dto.businessName as string, // required for providers by RegisterSchema
                  ownerName: ownerNameOf(dto),
                  providerType: dto.providerType || 'MECHANIC',
                  description:
                    dto.description || 'Automotive service & parts specialist',
                  phone,
                  address: dto.address as string, // required for providers by RegisterSchema
                  latitude: dto.latitude as number,
                  longitude: dto.longitude as number,
                  verificationStatus: 'PENDING',
                  towingVehicleTypes: dto.towingVehicleTypes ?? [],
                  maxVehicleWeightKg: dto.maxVehicleWeightKg,
                  towingBaseFee: dto.towingBaseFee,
                  towingPerKmFee: dto.towingPerKmFee,
                },
              }
            : undefined,
      },
      include: {
        customerProfile: true,
        providerProfile: true,
      },
    });

    // A code requested while this account was being created must not open it (verify-otp would sign its
    // holder in; on staging the reply shows the code). After the insert, so none issued before survives.
    try {
      await this.prisma.oTP.deleteMany({ where: { phone } });
    } catch (error) {
      this.logger.warn(`Could not clear the sign-up code after registering: ${(error as Error).message}`);
    }

    const tokens = await this.generateTokenPair(user);

    return {
      user: this.sanitizeUser(user),
      ...tokens,
    };
  }

  async login(dto: LoginDto, ip?: string) {
    const rawTerm = (dto.emailOrPhone || dto.email || '').trim();
    const term = rawTerm.toLowerCase();
    // H3: a phone identifier is normalized to E.164 so 9876543210,
    // 09876543210 and +91 98765 43210 all reach the same account.
    const phoneTerm = rawTerm.includes('@')
      ? rawTerm
      : (normalizePhone(rawTerm) ?? rawTerm);

    // Lock counted by the identifier (whether or not an account exists, so it never reveals which
    // emails/phones are registered) per network, plus a per-identifier ceiling. Checked before any
    // password work.
    const identifier = rawTerm.includes('@') ? term : phoneTerm;
    const idKey = `weyro:login:fail:${crypto.createHash('sha256').update(identifier).digest('hex')}`;
    const lockKey: LoginLock = { pair: `${idKey}:${otpRequester(ip)}`, id: idKey };
    if (
      (await this.loginFailures(lockKey.pair)) >= LOGIN_MAX_FAILURES ||
      (await this.loginFailures(lockKey.id)) >= LOGIN_MAX_FAILURES_PER_ACCOUNT
    ) {
      throw new HttpException(
        'Too many failed attempts. Try again in 15 minutes, or reset your password.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.prisma.user.findFirst({
      where: {
        OR: [{ email: term }, { phone: phoneTerm }],
      },
      include: {
        customerProfile: true,
        providerProfile: true,
      },
    });

    // Constant-time check to prevent timing attacks
    const hashToCompare = user ? user.passwordHash : DUMMY_HASH;
    const isPasswordValid = await bcrypt.compare(dto.password, hashToCompare);

    // H1: a password can only authenticate an account whose phone was proven
    // via OTP. Legacy unverified rows must sign in with an OTP first.
    if (!user || !isPasswordValid || !user.isActive || user.deletedAt || !user.phoneVerified) {
      const failures = await this.recordLoginFailure(lockKey);
      this.logger.warn(
        `${LOGIN_FAILED_MARKER}: ${maskIdentifier(identifier)} from ${ip ?? 'unknown ip'} (${failures}/${LOGIN_MAX_FAILURES})`,
      );
      throw new UnauthorizedException('Invalid email/phone or password');
    }
    if (user.role === 'ADMIN') {
      await this.assertAdminTotp(user, dto.totpCode, lockKey, ip);
    }
    await this.clearLoginFailures(lockKey);
    if (user.role === 'ADMIN') {
      this.logger.warn(`${ADMIN_LOGIN_MARKER}: admin signed in from ${ip ?? 'unknown ip'}`);
    }

    // Move an older (cost 12) hash to BCRYPT_COST, using the password we just verified.
    // Compare-and-set on the old hash, so a password change at the same moment is never undone.
    // Best effort: a failed upgrade never blocks the login (it is retried next time).
    if (bcrypt.getRounds(user.passwordHash) !== BCRYPT_COST) {
      try {
        const upgraded = await bcrypt.hash(dto.password, BCRYPT_COST);
        await this.prisma.user.updateMany({
          where: { id: user.id, passwordHash: user.passwordHash },
          data: { passwordHash: upgraded },
        });
      } catch (err) {
        this.logger.warn(`Password re-hash skipped: ${(err as Error).message}`);
      }
    }

    const tokens = await this.generateTokenPair(user);

    return {
      user: this.sanitizeUser(user),
      ...tokens,
    };
  }

  async refreshToken(refreshTokenStr: string) {
    const tokenHash = this.hashToken(refreshTokenStr);

    // M3: look up the token row WITHOUT the revokedAt filter first so a
    // replay of an already-rotated token is distinguished from a fully
    // unknown token.
    const tokenRow = await this.prisma.refreshToken.findFirst({
      where: { tokenHash },
    });

    if (!tokenRow) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    // Reuse of an already-rotated token means either replay (benign) or a
    // stolen-token attack (malicious). In both cases the safest response is
    // to revoke every token in the rotation family and make the user log in
    // again.
    if (tokenRow.revokedAt) {
      const familyId = tokenRow.familyId ?? tokenRow.id;
      await this.endLoginRows(tokenRow.userId, familyId);
      // The thief may already hold an access token minted from this family: end those too
      // (this login only; the user's other devices keep working).
      await this.revocation?.revokeFamily(familyId);
      this.logger.warn(
        `Refresh token reuse detected (family=${tokenRow.familyId?.slice(0, 8) ?? 'n/a'}) — family revoked`,
      );
      throw new UnauthorizedException(
        'Refresh token reuse detected; all sessions for this login were revoked. Please sign in again.',
      );
    }

    if (tokenRow.expiresAt < new Date()) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const storedToken = await this.prisma.refreshToken.findUnique({
      where: { id: tokenRow.id },
      include: {
        user: {
          include: {
            customerProfile: true,
            providerProfile: true,
          },
        },
      },
    });

    // Same rule as password login (lifecycle #6): an account whose phone was never proven can't keep
    // minting sessions; it signs in with an SMS code first.
    if (!storedToken || !storedToken.user.isActive || storedToken.user.deletedAt || !storedToken.user.phoneVerified) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    // Rotate token atomically: revoke current and issue a new one in the
    // SAME rotation family.
    const newTokens = await this.prisma.$transaction(async (tx) => {
      // Lifecycle #7: logout, password reset and reuse revocations take the same lock, so a rotation
      // can't mint a child after (and outside) a revocation of this user's sessions.
      await lockUserSessions(tx, storedToken.userId);
      // Atomic rotation: only the winner of a concurrent refresh may revoke
      // and replace this row. The loser must not mint a second live chain.
      const claimed = await tx.refreshToken.updateMany({
        where: { id: storedToken.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (claimed.count === 0) return null;

      return await this.generateTokenPair(storedToken.user, tx, storedToken.familyId);
    });
    if (!newTokens) {
      // M4: two clients refreshed the same token at once. The app refreshes single-flight, so the
      // other one is a copy of the token: end the whole login (winner included), like reuse below.
      const familyId = storedToken.familyId ?? storedToken.id;
      await this.endLoginRows(storedToken.userId, familyId);
      await this.revocation?.revokeFamily(familyId);
      this.logger.warn(`Concurrent refresh of one token (family=${familyId.slice(0, 8)}) — family revoked`);
      throw new UnauthorizedException('This login was used from two places at once and has been ended. Please sign in again.');
    }

    return {
      user: this.sanitizeUser(storedToken.user),
      ...newTokens,
    };
  }

  async logout(userId: string, refreshTokenStr?: string, pushToken?: string) {
    if (pushToken) {
      await this.prisma.pushToken.deleteMany({
        where: { userId, token: pushToken },
      });
    }
    if (refreshTokenStr) {
      // End the whole login this token belongs to, not just the presented row: if a copy was
      // rotated first, the presented row is already revoked and the copy's chain would live on.
      const row = await this.prisma.refreshToken.findFirst({
        where: { userId, tokenHash: this.hashToken(refreshTokenStr) },
        select: { id: true, familyId: true, revokedAt: true },
      });
      if (row) {
        const familyId = row.familyId ?? row.id;
        await this.endLoginRows(userId, familyId);
        // Presenting an already-rotated token is the copy case: cut that login's access tokens too.
        if (row.revokedAt) await this.revocation?.revokeFamily(familyId);
      }
    } else {
      await this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    return { success: true, message: 'Logged out successfully' };
  }

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        customerProfile: true,
        providerProfile: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User profile not found');
    }

    return this.sanitizeUser(user);
  }

  /**
   * Send a 6-digit OTP to the user's phone through the configured SMS gateway.
   * Only the HMAC hash of the code is stored.
   */
  async sendOtp(dto: SendOtpDto, ip?: string) {
    const phone = dto.phone.trim();

    // One client IP may only ask for a few codes an hour, whatever the numbers.
    if (ip) await this.assertOtpIpAllowance(ip);
    // H5: per-phone cooldown / daily caps and the global hourly cap. A resend
    // after the cooldown simply replaces the previous code.
    await this.reserveOtpSend(phone, otpRequester(ip));

    // Generate 6-digit code; store ONLY its HMAC hash (C1/C2 remediation)
    const code = crypto.randomInt(100000, 1000000).toString();
    const codeHash = this.hashOtp(phone, code);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // H5: deliver FIRST. The OTP row is only written once the SMS gateway
    // accepted the message, so a failed send never leaves a live code behind.
    try {
      await this.smsGateway.sendOtp(phone, code);
    } catch (error) {
      this.logger.error(
        `OTP delivery failed for ${phone.slice(0, 3)}******${phone.slice(-2)}: ${(error as Error).message}`,
      );
      throw new ServiceUnavailableException(
        'We could not send the verification code right now. Please try again shortly.',
      );
    }

    await this.prisma.oTP.upsert({
      where: { phone },
      update: {
        code: codeHash,
        purpose: dto.purpose,
        attempts: 0,
        expiresAt,
        verifiedAt: null,
      },
      create: {
        phone,
        code: codeHash,
        purpose: dto.purpose || 'login',
        expiresAt,
      },
    });

    return {
      status: 'sent',
      phone,
      expiresInSeconds: 600,
      // Dev-only: return the code so it can be tested without an SMS gateway
      ...(env.OTP_DEBUG_ECHO === 'true' || (await this.showsSignupCode(phone, dto.purpose)) ? { code } : {}),
    };
  }

  /**
   * Staging has no SMS yet, so testers get their sign-up code in the reply. Staging is public: only
   * for a number with no account, because verify-otp would sign the caller in to an existing one.
   */
  private async showsSignupCode(phone: string, purpose?: string): Promise<boolean> {
    if (env.APP_ENV !== 'staging' || env.SMS_PROVIDER !== 'console' || purpose !== 'register') return false;
    return !(await this.prisma.user.findUnique({ where: { phone }, select: { id: true } }));
  }

  /**
   * H5: reserve one OTP send for `phone`, or throw.
   *  - 1 send per 30 s per phone (429)
   *  - 5 sends per 24 h per phone (429)
   *  - OTP_GLOBAL_HOURLY_CAP sends per hour for registered numbers, and the same again for new
   *    numbers (503, logged as an error)
   * Uses Redis when it is ready (atomic Lua script), otherwise counts rows in
   * `otp_sends` under a per-phone advisory lock.
   */
  private async reserveOtpSend(phone: string, requester: string): Promise<void> {
    const cap = env.OTP_GLOBAL_HOURLY_CAP;
    const cooldown = AuthService.OTP_RESEND_COOLDOWN_SECONDS;
    const dailyMax = AuthService.OTP_MAX_SENDS_PER_DAY;
    let phoneMax = AuthService.OTP_MAX_SENDS_PER_PHONE_PER_DAY;

    // H8: existing accounts and new numbers get separate hourly caps. Spraying random numbers (or
    // sign-ups) can then exhaust only the "new" allowance; registered users can still get a code.
    const known = Boolean(
      await this.prisma.user.findFirst({ where: { phone, deletedAt: null }, select: { id: true } }),
    );
    const bucket = known ? 'known' : 'new';
    if (known) phoneMax = AuthService.OTP_MAX_SENDS_PER_KNOWN_PHONE_PER_DAY;
    let verdict: 'ok' | 'cooldown' | 'daily' | 'global' | null = null;
    /** Sends counted this hour, including this one (for the 80% warning). */
    let sentThisHour = 0;

    if (this.redis && this.redis.status === 'ready') {
      const hourBucket = Math.floor(Date.now() / 3_600_000);
      const script = `
        if redis.call('EXISTS', KEYS[1]) == 1 then return 1 end
        local g = tonumber(redis.call('GET', KEYS[3]) or '0')
        if g >= tonumber(ARGV[5]) then return 3 end
        local d = tonumber(redis.call('GET', KEYS[2]) or '0')
        if d >= tonumber(ARGV[3]) then return 2 end
        local t = tonumber(redis.call('GET', KEYS[4]) or '0')
        if t >= tonumber(ARGV[6]) then return 2 end
        redis.call('SET', KEYS[1], '1', 'EX', ARGV[1])
        local fresh = redis.call('INCR', KEYS[2]) == 1
        if fresh then redis.call('EXPIRE', KEYS[2], ARGV[2]) end
        if redis.call('INCR', KEYS[4]) == 1 then
          redis.call('EXPIRE', KEYS[4], ARGV[2])
          fresh = true
        end
        if redis.call('INCR', KEYS[3]) == 1 then redis.call('EXPIRE', KEYS[3], ARGV[4]) end
        if fresh then return 4 end
        return 0
      `;
      const cooldownKey = `weyro:otp:send:cooldown:${phone}`;
      const dailyKey = `weyro:otp:send:daily:${phone}:${requester}`;
      const phoneKey = `weyro:otp:send:phone:${phone}`;
      const globalKey = `weyro:otp:send:global:${bucket}:${hourBucket}`;
      let freshDaily = false;
      try {
        const result = Number(
          await this.redis.eval(
            script,
            4,
            cooldownKey,
            dailyKey,
            globalKey,
            phoneKey,
            String(cooldown),
            '86400',
            String(dailyMax),
            '3660',
            String(cap),
            String(phoneMax),
          ),
        );
        // 4 = ok, and a daily counter was just created (first send in 24 h, or Redis lost it).
        freshDaily = result === 4;
        verdict = (['ok', 'cooldown', 'daily', 'global'] as const)[result] ?? 'ok';
        if (verdict === 'ok') sentThisHour = Number(await this.redis.get(globalKey));
      } catch (error) {
        this.logger.warn(
          `Redis OTP send limiter unavailable, using database counts: ${(error as Error).message}`,
        );
      }
      if (verdict === 'ok') {
        verdict = await this.reconcileOtpSendWithDb(phone, requester, known, freshDaily, { cooldownKey, dailyKey, globalKey, phoneKey });
      }
    }

    if (verdict === null) {
      verdict = await this.prisma.$transaction(async (tx) => {
        // Serialize concurrent sends for the same phone.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`otp-send:${phone}`}))`;
        const now = Date.now();
        const day = { gte: new Date(now - 24 * 3_600_000) };
        const [recent, today, thisHour, phoneToday] = await Promise.all([
          tx.otpSend.count({ where: { phone, createdAt: { gte: new Date(now - cooldown * 1000) } } }),
          tx.otpSend.count({ where: { phone, requester, createdAt: day } }),
          tx.otpSend.count({ where: { knownUser: known, createdAt: { gte: new Date(now - 3_600_000) } } }),
          tx.otpSend.count({ where: { phone, createdAt: day } }),
        ]);
        if (recent > 0) return 'cooldown' as const;
        if (thisHour >= cap) return 'global' as const;
        if (today >= dailyMax || phoneToday >= phoneMax) return 'daily' as const;
        sentThisHour = thisHour + 1;
        await tx.otpSend.create({ data: { phone, knownUser: known, requester } });
        // Keep the log small: drop rows older than the longest window we use.
        if (crypto.randomInt(0, 50) === 0) {
          await tx.otpSend.deleteMany({
            where: { createdAt: { lt: new Date(now - 48 * 3_600_000) } },
          });
        }
        return 'ok' as const;
      });
    }

    if (verdict === 'cooldown') {
      throw new HttpException(
        `Please wait ${cooldown} seconds before requesting another code.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (verdict === 'daily') {
      throw new HttpException(
        'Too many verification codes requested for this number. Try again tomorrow.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (verdict === 'ok' && sentThisHour >= Math.ceil(cap * 0.8)) {
      await this.alertOnce(
        `otp-80-${bucket}`,
        `${OTP_ALERT_MARKER}: OTP sends to ${bucket} numbers at ${sentThisHour}/${cap} this hour (80% of the global cap). Possible SMS pumping; investigate.`,
      );
    }
    if (verdict === 'global') {
      await this.alertOnce(
        `otp-cap-${bucket}`,
        `${OTP_ALERT_MARKER}: OTP global hourly cap (${cap}) reached for ${bucket} numbers — refusing their sends. Possible SMS pumping attack; investigate.`,
      );
      throw new ServiceUnavailableException(
        'Verification codes are temporarily unavailable. Please try again later.',
      );
    }
  }

  /**
   * Per-IP hourly cap on code sends (OTP_IP_HOURLY_CAP), shared through Redis when it is up,
   * otherwise counted in this process. Fixed one-hour windows.
   */
  private async assertOtpIpAllowance(ip: string): Promise<void> {
    const cap = env.OTP_IP_HOURLY_CAP;
    const hourBucket = Math.floor(Date.now() / 3_600_000);
    let count: number | null = null;
    if (this.redis && this.redis.status === 'ready') {
      const key = `weyro:otp:send:ip:${ip}:${hourBucket}`;
      try {
        count = Number(
          await this.redis.eval(
            `local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end return n`,
            1,
            key,
            '3660',
          ),
        );
      } catch (error) {
        this.logger.warn(`Redis OTP IP limiter unavailable, counting locally: ${(error as Error).message}`);
      }
    }
    if (count === null) {
      const entry = this.otpSendsByIp.get(ip);
      count = entry && entry.hour === hourBucket ? entry.count + 1 : 1;
      this.otpSendsByIp.set(ip, { hour: hourBucket, count });
      if (this.otpSendsByIp.size > 10_000) {
        for (const [key, value] of this.otpSendsByIp) {
          if (value.hour !== hourBucket) this.otpSendsByIp.delete(key);
        }
      }
    }
    if (count > cap) {
      throw new HttpException(
        'Too many verification codes requested from this network. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Failed logins for this identifier in the current window (Redis, or this process without it). */
  private async loginFailures(key: string): Promise<number> {
    if (this.redis && this.redis.status === 'ready') {
      try {
        return Number((await this.redis.get(key)) ?? 0);
      } catch {
        // fall through to the local count
      }
    }
    const entry = this.loginFailuresLocal.get(key);
    return entry && entry.until > Date.now() ? entry.count : 0;
  }

  /** Counts a failed login for the identifier on this network and overall; returns the network count. */
  private async recordLoginFailure(lock: LoginLock): Promise<number> {
    await this.bumpLoginCounter(lock.id);
    return this.bumpLoginCounter(lock.pair);
  }

  private async bumpLoginCounter(key: string): Promise<number> {
    if (this.redis && this.redis.status === 'ready') {
      try {
        return Number(
          await this.redis.eval(
            `local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end return n`,
            1,
            key,
            String(LOGIN_LOCK_SECONDS),
          ),
        );
      } catch (error) {
        this.logger.warn(`Redis login limiter unavailable, counting locally: ${(error as Error).message}`);
      }
    }
    const now = Date.now();
    const entry = this.loginFailuresLocal.get(key);
    const next = entry && entry.until > now ? { count: entry.count + 1, until: entry.until } : { count: 1, until: now + LOGIN_LOCK_SECONDS * 1000 };
    this.loginFailuresLocal.set(key, next);
    if (this.loginFailuresLocal.size > 10_000) {
      for (const [k, v] of this.loginFailuresLocal) if (v.until <= now) this.loginFailuresLocal.delete(k);
    }
    return next.count;
  }

  /** A correct login clears both counts: the owner's own typos never count toward the ceiling. */
  private async clearLoginFailures(lock: LoginLock): Promise<void> {
    this.loginFailuresLocal.delete(lock.pair);
    this.loginFailuresLocal.delete(lock.id);
    if (this.redis && this.redis.status === 'ready') {
      await this.redis.del(lock.pair, lock.id).catch(() => undefined);
    }
  }

  /** Log an alert at most once per hour across all servers (Redis), or per process without it. */
  private async alertOnce(kind: string, message: string): Promise<void> {
    const key = `weyro:alert:${kind}:${Math.floor(Date.now() / 3_600_000)}`;
    let first: boolean;
    if (this.redis && this.redis.status === 'ready') {
      try {
        first = (await this.redis.set(key, '1', 'EX', 3660, 'NX')) === 'OK';
      } catch {
        first = !this.alertsSent.has(key);
      }
    } else {
      first = !this.alertsSent.has(key);
    }
    if (!first) return;
    this.alertsSent.add(key);
    if (this.alertsSent.size > 100) this.alertsSent.clear();
    this.logger.error(message);
  }

  /**
   * Redis path, after the script allowed a send. If the daily counter is new,
   * restore it from `otp_sends` so a Redis flush can't reset the per-phone cap
   * (one indexed count, only on the first send per phone per 24 h). Then
   * mirror the send into `otp_sends` as a durable log. Both steps are
   * best-effort: a database error is logged and the send goes ahead.
   */
  private async reconcileOtpSendWithDb(
    phone: string,
    requester: string,
    known: boolean,
    freshDaily: boolean,
    { cooldownKey, dailyKey, globalKey, phoneKey }: { cooldownKey: string; dailyKey: string; globalKey: string; phoneKey: string },
  ): Promise<'ok' | 'daily'> {
    if (freshDaily) {
      try {
        const day = { gte: new Date(Date.now() - 24 * 3_600_000) };
        const [today, phoneToday] = await Promise.all([
          this.prisma.otpSend.count({ where: { phone, requester, createdAt: day } }),
          this.prisma.otpSend.count({ where: { phone, createdAt: day } }),
        ]);
        if (today > 0) await this.redis!.set(dailyKey, String(today + 1), 'EX', 86400);
        if (phoneToday > 0) await this.redis!.set(phoneKey, String(phoneToday + 1), 'EX', 86400);
        const phoneMax = known ? AuthService.OTP_MAX_SENDS_PER_KNOWN_PHONE_PER_DAY : AuthService.OTP_MAX_SENDS_PER_PHONE_PER_DAY;
        if (today >= AuthService.OTP_MAX_SENDS_PER_DAY || phoneToday >= phoneMax) {
          // This send is refused: don't count it globally, and drop the cooldown the
          // script set so a retry gets the daily message, not "wait 30 seconds".
          await this.redis!.decr(globalKey);
          await this.redis!.del(cooldownKey);
          return 'daily';
        }
      } catch (error) {
        this.logger.error(`OTP daily-cap reconcile failed: ${(error as Error).message}`);
      }
    }
    try {
      await this.prisma.otpSend.create({ data: { phone, knownUser: known, requester } });
      // Same pruning as the database branch, which rarely runs while Redis is up.
      if (crypto.randomInt(0, 50) === 0) {
        await this.prisma.otpSend.deleteMany({
          where: { createdAt: { lt: new Date(Date.now() - 48 * 3_600_000) } },
        });
      }
    } catch (error) {
      this.logger.error(`OTP send log write failed: ${(error as Error).message}`);
    }
    return 'ok';
  }

  /**
   * Verify a 6-digit OTP and optionally mark the phone as verified.
   * On successful verification for login/register, returns JWT tokens.
   */
  /**
   * Sliding-window gate for verify-otp (and reset/register, which check a code too): 10 a minute
   * per number AND network, so a stranger can't keep the owner's window full (lifecycle #10, OWASP),
   * and 30 a minute per number overall. Each code's own attempt cap (attempts < maxAttempts) is what
   * stops guessing a 6-digit code and stays per code.
   */
  private async assertPhoneVerifyAllowance(phone: string, ip?: string): Promise<void> {
    // Per-network first: an attempt it refuses must not use up the number-wide allowance.
    const ok =
      (await this.withinVerifyWindow(`weyro:otp:verify:${phone}:${otpRequester(ip)}`, AuthService.VERIFY_MAX_PER_WINDOW)) &&
      (await this.withinVerifyWindow(`weyro:otp:verify:${phone}`, AuthService.VERIFY_MAX_PER_PHONE_WINDOW));
    if (!ok) {
      throw new BadRequestException(
        'Too many verification attempts for this number. Please wait a minute and try again.',
      );
    }
  }

  /**
   * One sliding window: an atomic Redis sorted-set when available, so N replicas enforce one shared
   * limit; otherwise this process's map. Counts the attempt and returns whether it is allowed.
   */
  private async withinVerifyWindow(key: string, max: number): Promise<boolean> {
    const now = Date.now();
    const windowMs = AuthService.VERIFY_WINDOW_MS;
    if (this.redis && this.redis.status === 'ready') {
      const script = `
        local key = KEYS[1]
        local now = tonumber(ARGV[1])
        local window = tonumber(ARGV[2])
        local max = tonumber(ARGV[3])
        redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
        local count = redis.call('ZCARD', key)
        if count >= max then return 0 end
        redis.call('ZADD', key, now, ARGV[4])
        redis.call('PEXPIRE', key, window)
        return 1
      `;
      try {
        const allowed = await this.redis.eval(
          script,
          1,
          key,
          String(now),
          String(windowMs),
          String(max),
          `${now}:${crypto.randomBytes(6).toString('hex')}`,
        );
        return Number(allowed) !== 0;
      } catch (error) {
        this.logger.warn(
          `Redis OTP throttle unavailable, falling back to local window: ${(error as Error).message}`,
        );
      }
    }

    const recent = (this.verifyAttemptsByPhone.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return false;
    recent.push(now);
    this.verifyAttemptsByPhone.set(key, recent);

    // Opportunistic cleanup to keep the map bounded
    if (this.verifyAttemptsByPhone.size > 10_000) {
      for (const [k, times] of this.verifyAttemptsByPhone) {
        if (!times.some((t) => now - t < windowMs)) {
          this.verifyAttemptsByPhone.delete(k);
        }
      }
    }
    return true;
  }

  async verifyOtp(dto: VerifyOtpDto, ip?: string) {
    const phone = dto.phone.trim();
    // M2: phone-scoped rate limit BEFORE any DB work
    await this.assertPhoneVerifyAllowance(phone, ip);

    const otp = await this.prisma.oTP.findUnique({
      where: { phone },
    });

    if (!otp) {
      throw new BadRequestException('No OTP found for this phone number');
    }

    if (otp.verifiedAt) {
      throw new BadRequestException('OTP has already been verified');
    }

    // A recovery code must never double as a login credential.
    if (otp.purpose === 'reset_password') {
      throw new BadRequestException('OTP is not valid for this action');
    }

    if (dto.purpose && otp.purpose && dto.purpose !== otp.purpose) {
      throw new BadRequestException('OTP is not valid for this action');
    }

    if (otp.expiresAt < new Date()) {
      throw new BadRequestException('OTP has expired');
    }

    // NOTE: no pre-read attempts check here — the ceiling is enforced
    // atomically by the conditional updateMany gate below (C2 fix).

    // Increment attempts ATOMICALLY (C2): conditional updateMany on the
    // attempts ceiling so a concurrent guess race cannot bypass the limit.
    // If the gate returns 0 rows something raced past the ceiling — lockout.
    const gate = await this.prisma.oTP.updateMany({
      where: {
        phone,
        verifiedAt: null,
        attempts: { lt: otp.maxAttempts },
      },
      data: { attempts: { increment: 1 } },
    });

    if (gate.count === 0) {
      // Invalidate the record entirely once the ceiling is hit.
      await this.prisma.oTP.deleteMany({ where: { phone, verifiedAt: null } });
      throw new BadRequestException(
        'Maximum OTP verification attempts exceeded',
      );
    }

    if (!this.otpMatches(phone, dto.code, otp.code)) {
      throw new BadRequestException('Invalid OTP code');
    }

    // Mark OTP as verified
    await this.prisma.oTP.update({
      where: { phone },
      data: { verifiedAt: new Date() },
    });

    // Find or create user by phone
    let user = await this.prisma.user.findUnique({
      where: { phone },
      include: {
        customerProfile: true,
        providerProfile: true,
      },
    });

    if (user && (!user.isActive || user.deletedAt)) {
      throw new UnauthorizedException('This account is disabled');
    }
    // H1: an SMS code alone (SIM swap, intercepted SMS) must never open an admin account.
    if (user?.role === 'ADMIN') {
      this.logger.warn(`${ADMIN_LOGIN_MARKER}: refused SMS-code login for an admin account`);
      throw new UnauthorizedException('Admin accounts sign in with password and authenticator code');
    }

    const isNewUser = !user;

    if (isNewUser) {
      // Auto-create a customer-profile user for OTP-based login
      user = await this.prisma.user.create({
        data: {
          phone,
          passwordHash: '', // OTP-authenticated users have no password
          role: 'CUSTOMER',
          phoneVerified: true,
          customerProfile: {
            create: {
              firstName: 'Customer',
              lastName: '',
            },
          },
        },
        include: {
          customerProfile: true,
          providerProfile: true,
        },
      });
    } else if (!user!.phoneVerified) {
      // H1: this phone was claimed by a password registration that never
      // proved ownership (possible pre-takeover). The OTP holder is the real
      // owner: drop the claimant's password and kill every session they hold.
      const existing = user!;
      const families = await this.prisma.$transaction(async (tx) => {
        await lockUserSessions(tx, existing.id);
        const live = await tx.refreshToken.findMany({
          where: { userId: existing.id, revokedAt: null },
          select: { familyId: true },
        });
        await tx.user.update({ where: { id: existing.id }, data: { phoneVerified: true, passwordHash: '' } });
        await tx.refreshToken.updateMany({ where: { userId: existing.id, revokedAt: null }, data: { revokedAt: new Date() } });
        return [...new Set(live.map((t) => t.familyId))];
      });
      // Lifecycle #13: the claimant's live access tokens and sockets end too. Per login (family), not
      // revokeUser: the owner's new login is minted in this same second and must survive.
      for (const familyId of families) await this.revocation?.revokeFamily(familyId);
      user = { ...existing, phoneVerified: true, passwordHash: '' };
    }

    const tokens = await this.generateTokenPair(user as any);

    return {
      status: 'verified',
      isNewUser,
      user: this.sanitizeUser(user),
      ...tokens,
    };
  }

  /**
   * Reset a user's password after OTP verification (purpose: 'reset_password').
   * Verifies the OTP, then updates the password hash and marks the OTP as used.
   */
  async resetPassword(dto: ResetPasswordDto, ip?: string) {
    const phone = dto.phone.trim();
    // Same per-phone attempt window as verify-otp: the reset code is just as guessable.
    await this.assertPhoneVerifyAllowance(phone, ip);

    const otp = await this.prisma.oTP.findUnique({
      where: { phone },
    });

    if (!otp) {
      throw new BadRequestException('No OTP found for this phone number');
    }

    if (otp.verifiedAt) {
      throw new BadRequestException('OTP has already been used');
    }

    if (otp.expiresAt < new Date()) {
      throw new BadRequestException('OTP has expired');
    }

    if (otp.purpose !== 'reset_password') {
      throw new BadRequestException('OTP was not issued for password reset');
    }

    const gate = await this.prisma.oTP.updateMany({
      where: {
        phone,
        verifiedAt: null,
        purpose: 'reset_password',
        attempts: { lt: otp.maxAttempts },
      },
      data: { attempts: { increment: 1 } },
    });

    if (gate.count === 0) {
      await this.prisma.oTP.deleteMany({ where: { phone, verifiedAt: null } });
      throw new BadRequestException(
        'Maximum OTP verification attempts exceeded',
      );
    }

    if (!this.otpMatches(phone, dto.code, otp.code)) {
      throw new BadRequestException('Invalid OTP code');
    }

    const user = await this.prisma.user.findUnique({
      where: { phone },
    });

    // A disabled or deleted account can't sign in anyway: refuse before spending a hash on it.
    // ADMIN too (lifecycle #12): an SMS code never changes an admin's password, same as verify-otp
    // refuses admins; the operator resets it. Same error, so admin accounts aren't revealed.
    if (!user || !user.isActive || user.deletedAt || user.role === 'ADMIN') {
      // Same error as a wrong code: the response must not reveal whether an
      // account exists for this phone number.
      throw new BadRequestException('Invalid OTP code');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_COST);

    await this.prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, user.id); // lifecycle #7: no rotation slips past the reset
      await tx.user.update({
        where: { id: user.id },
        // The reset code proved this phone belongs to the caller (same rule as H1 in verifyOtp), so the
        // phone is verified now. Without this an older unverified account could never log in with
        // the new password (login requires phoneVerified).
        data: { passwordHash, phoneVerified: true },
      });
      await tx.oTP.update({ where: { phone }, data: { verifiedAt: new Date() } });
    });
    // A password reset ends every session (refresh rows, access tokens, devices' push tokens): done
    // by revokeUser below under the same per-user lock, or by endAllLoginRows when it isn't wired.
    // M3: ...including access tokens already issued (they'd otherwise live up to 15 more minutes).
    if (this.revocation) await this.revocation.revokeUser(user.id);
    else await this.endAllLoginRows(user.id);

    return { status: 'reset', phone };
  }

  private async generateTokenPair(
    user: {
      id: string;
      email: string | null;
      phone: string;
      role: any;
      customerProfile?: { id: string } | null;
      providerProfile?: { id: string; verificationStatus?: any } | null;
    },
    tx?: any,
    familyId?: string,
  ) {
    // Fresh login: the minted token is its own rotation-family root.
    // Rotation ("refresh"): the new token inherits the existing family.
    const fid = familyId || crypto.randomUUID();
    const payload: AuthUserPayload = {
      sub: user.id,
      email: user.email ?? undefined,
      phone: user.phone,
      role: user.role,
      customerProfileId: user.customerProfile?.id,
      providerProfileId: user.providerProfile?.id,
      verificationStatus: user.providerProfile?.verificationStatus,
      fid,
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      secret: env.JWT_ACCESS_SECRET,
      expiresIn: env.JWT_ACCESS_EXPIRES_IN as any,
    });

    const rawRefreshToken = crypto.randomBytes(40).toString('hex');
    const tokenHash = this.hashToken(rawRefreshToken);
    const expiresAt = this.refreshTokenExpiry();

    const db = tx || this.prisma;
    await db.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        familyId: fid,
        expiresAt,
      },
    });

    return {
      accessToken,
      refreshToken: rawRefreshToken,
    };
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private refreshTokenExpiry(): Date {
    const raw = env.JWT_REFRESH_EXPIRES_IN;
    const match = /^(\d+)([smhd])$/.exec(raw);

    if (!match) {
      throw new Error(
        `Invalid JWT_REFRESH_EXPIRES_IN value: "${raw}". Use e.g. 7d, 12h, 30m.`,
      );
    }

    const value = Number(match[1]);
    const unitMs: Record<string, number> = {
      s: 1000,
      m: 60_000,
      h: 3_600_000,
      d: 86_400_000,
    };

    return new Date(Date.now() + value * unitMs[match[2]]);
  }

  /**
   * H1: admin password login also needs a code from an authenticator app. The first admin login
   * creates the secret and returns it (once per pending setup) so it can be added to the app; the
   * account is enrolled when the first code is accepted. Wrong codes count as failed logins.
   */
  private async assertAdminTotp(
    user: { id: string; email: string | null; phone: string; totpSecret: string | null; totpEnabledAt: Date | null; totpLastStep: number | null },
    code: string | undefined,
    lockKey: LoginLock,
    ip?: string,
  ): Promise<void> {
    // The secret is provisioned out of band (`npm run db:admin-totp`), never handed out here: a login
    // that returned it would let anyone with the password enrol their own authenticator.
    const secret = user.totpSecret;
    if (!secret) {
      this.logger.warn(`${ADMIN_LOGIN_MARKER}: refused admin login, 2-step not provisioned`);
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'TOTP_NOT_PROVISIONED',
        message: "This admin account's 2-step sign-in isn't set up yet. Ask the operator to run the setup step.",
      });
    }
    if (!code) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'TOTP_REQUIRED',
        message: 'Enter the 6-digit code from your authenticator app.',
      });
    }

    const step = verifyTotp(secret, code, Date.now(), user.totpLastStep);
    // Compare-and-set on the last step: two logins racing with the same code can't both pass.
    const accepted =
      step !== null &&
      (
        await this.prisma.user.updateMany({
          where: { id: user.id, totpSecret: secret, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
          data: { totpLastStep: step, ...(user.totpEnabledAt ? {} : { totpEnabledAt: new Date() }) },
        })
      ).count === 1;
    if (!accepted) {
      const failures = await this.recordLoginFailure(lockKey);
      this.logger.warn(`${LOGIN_FAILED_MARKER}: wrong admin authenticator code from ${ip ?? 'unknown ip'} (${failures}/${LOGIN_MAX_FAILURES})`);
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'TOTP_INVALID',
        message: 'That authenticator code is wrong or already used. Wait for the next code and try again.',
      });
    }
  }

  /**
   * End one login's rows under the per-user lock (lifecycle #7): its refresh tokens and the push
   * token of the device it registered (#1). Access tokens are cut by revocation.revokeFamily.
   */
  private async endLoginRows(userId: string, familyId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, userId);
      await tx.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.pushToken.deleteMany({ where: { familyId } });
    });
  }

  /** Every login of the user (fallback when no revocation service is wired, e.g. some tests). */
  private async endAllLoginRows(userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, userId);
      await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.pushToken.deleteMany({ where: { userId } });
    });
  }

  private sanitizeUser(user: any) {
    // exclusions for token/secret columns — kept explicit for future dates
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { passwordHash, refreshTokens, providerProfile, totpSecret, totpLastStep, ...sanitized } = user;

    if (!providerProfile) {
      return sanitized;
    }

    // KYC object keys and the reviewer's identity/notes are internal. They used
    // to travel in every auth response (login, refresh, verify-otp, /auth/me).
    const {
      verificationDocuments: _verificationDocuments,
      verifiedBy: _verifiedBy,
      auditorNotes: _auditorNotes,
      ...publicProvider
    } = providerProfile;

    return { ...sanitized, providerProfile: publicProvider };
  }
}
