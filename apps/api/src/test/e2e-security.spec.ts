import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { getStorageToken, ThrottlerStorageService } from '@nestjs/throttler';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.constants';
import { AppModule } from '../app.module';
import { env } from '../config/env.config';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';

/**
 * Phase 1 security regressions — authentication, authorization, validation.
 * Runs against the real Postgres / PostGIS database like the other e2e suites.
 */

const API = '/api/v1';
const password = 'SecurityPass123!';

interface Session {
  accessToken: string;
  refreshToken?: string;
  userId: string;
  profileId?: string;
}

describe('Security foundations (Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let authService: AuthService;
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  let phoneSeq = 0;
  const http = () => request(app.getHttpServer());

  const register = async (
    tag: string,
    role: 'CUSTOMER' | 'PROVIDER',
  ): Promise<Session> => {
    // Use the service directly so the suite doesn't exhaust the HTTP
    // registration throttle (5/min) — the endpoint itself is covered by the
    // validation test below.
    const phone = `+919${String(Date.now() % 100000).padStart(5, '0')}${String(phoneSeq++).padStart(5, '0')}`;
    const otpCode = await seedRegisterOtp(prisma, phone);
    const res = await authService.register({
      email: `sec-${tag}-${suffix}@example.com`,
      phone,
      otpCode,
      password,
      role,
      firstName: 'Sec',
      lastName: tag,
      ...(role === 'PROVIDER'
        ? {
            providerType: 'GARAGE',
            businessName: `Security Garage ${tag}`,
            latitude: 12.9716,
            longitude: 77.5946,
            address: 'Bengaluru',
          }
        : {}),
    } as never);

    return {
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
      userId: res.user.id,
      profileId:
        (res.user as any).customerProfile?.id ??
        (res.user as any).providerProfile?.id,
    };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    authService = app.get(AuthService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('H5: a second OTP send within 30s is refused, and the OTP row only exists after a successful send', async () => {
    const phone = `+9191${String(Date.now()).slice(-8)}`;

    const first = await http().post(`${API}/auth/send-otp`).send({ phone, purpose: 'login' });
    expect(first.status).toBe(201);
    expect(await prisma.oTP.count({ where: { phone } })).toBe(1);
    expect(await prisma.otpSend.count({ where: { phone } })).toBe(1);

    const second = await http().post(`${API}/auth/send-otp`).send({ phone, purpose: 'login' });
    expect(second.status).toBe(429);
    expect(await prisma.otpSend.count({ where: { phone } })).toBe(1); // refused sends are not logged

    await prisma.otpSend.deleteMany({ where: { phone } });
    await prisma.oTP.deleteMany({ where: { phone } });
  });

  // Earlier sends today from someone else (no requester match), all outside the 30s cooldown.
  const seedSends = (phone: string, n: number) =>
    prisma.otpSend.createMany({
      data: Array.from({ length: n }, (_, i) => ({ phone, createdAt: new Date(Date.now() - (60 + i * 300) * 1000) })),
    });

  it('#27: another requester using 5 codes on a number does not lock its owner out (database limiter)', async () => {
    const phone = `+9190${String(Date.now()).slice(-8)}`;
    await seedSends(phone, 5);
    const res = await http().post(`${API}/auth/send-otp`).send({ phone, purpose: 'login' });
    expect(res.status).toBe(201);
    await prisma.otpSend.deleteMany({ where: { phone } });
    await prisma.oTP.deleteMany({ where: { phone } });
  });

  it('H5: a number that had 15 codes today gets no more, from anyone (database limiter, real Postgres)', async () => {
    const phone = `+9191${String(Date.now()).slice(-8)}`;
    await seedSends(phone, 15);
    const res = await http().post(`${API}/auth/send-otp`).send({ phone, purpose: 'login' });
    expect(res.status).toBe(429);
    expect(await prisma.oTP.count({ where: { phone } })).toBe(0);
    await prisma.otpSend.deleteMany({ where: { phone } });
  });

  it('H9: sign-up says nothing about existing accounts until the phone is proven, then one message for both', async () => {
    const existing = await register('h9', 'CUSTOMER');
    const user = await prisma.user.findUniqueOrThrow({ where: { id: existing.userId } });
    const attempt = (phone: string, email: string, otpCode: string) =>
      authService.register({ email, phone, otpCode, password, role: 'CUSTOMER', firstName: 'H', lastName: '9' } as never);

    // Existing email, attacker's own phone, wrong code: refused for the code, not for the email.
    const otherPhone = `+918${String(Date.now()).slice(-9)}`;
    await seedRegisterOtp(prisma, otherPhone, '111111');
    await expect(attempt(otherPhone, user.email!, '222222')).rejects.toMatchObject({ status: 400 });

    // With a valid code: existing email and existing phone get the same answer.
    const viaEmail = await attempt(otherPhone, user.email!, await seedRegisterOtp(prisma, otherPhone)).catch((e) => e);
    const viaPhone = await attempt(user.phone, `h9-new-${suffix}@example.com`, await seedRegisterOtp(prisma, user.phone)).catch((e) => e);
    expect(viaEmail.status).toBe(409);
    expect(viaPhone.status).toBe(409);
    expect(viaEmail.message).toBe(viaPhone.message);
    await prisma.oTP.deleteMany({ where: { phone: { in: [otherPhone, user.phone] } } });
  });

  it('rejects a forged JWT signature', async () => {
    const forged = await new JwtService().signAsync(
      { sub: 'attacker', role: 'ADMIN' },
      { secret: 'forged-secret-that-is-long-enough-32chars' },
    );

    const res = await http()
      .get(`${API}/auth/me`)
      .set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  it('rejects an expired JWT', async () => {
    const expired = await new JwtService().signAsync(
      { sub: 'user-1', role: 'CUSTOMER' },
      { secret: env.JWT_ACCESS_SECRET, expiresIn: '-5s' },
    );

    const res = await http()
      .get(`${API}/auth/me`)
      .set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });

  it('prevents a customer from reading another customer\'s request (IDOR)', async () => {
    const owner = await register('owner', 'CUSTOMER');
    const other = await register('other', 'CUSTOMER');

    const created = await http()
      .post(`${API}/damage-requests`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        category: 'REPAIR',
        title: 'Brake noise',
        description: 'Front brakes squeal at low speed.',
        address: 'Indiranagar, Bengaluru',
        latitude: 12.9784,
        longitude: 77.6408,
        urgency: 'NORMAL',
        mediaUrls: [],
        damagePhotos: [],
      });
    expect(created.status).toBe(201);

    const res = await http()
      .get(`${API}/damage-requests/${created.body.id}`)
      .set('Authorization', `Bearer ${other.accessToken}`);
    expect(res.status).toBe(403);
  });

  it('blocks non-admin users from admin endpoints', async () => {
    const customer = await register('admincheck', 'CUSTOMER');
    const res = await http()
      .get(`${API}/admin/overview`)
      .set('Authorization', `Bearer ${customer.accessToken}`);
    expect(res.status).toBe(403);
  });

  it('rejects unknown request properties (strict DTOs)', async () => {
    const res = await http().post(`${API}/auth/register`).send({
      email: `extra-${suffix}@example.com`,
      phone: `+9193${suffix.slice(-8)}`,
      otpCode: '123456',
      password,
      role: 'CUSTOMER',
      firstName: 'Extra',
      lastName: 'Field',
      isAdmin: true,
    });
    expect(res.status).toBe(400);
  });

  it('rejects provider registration without business identity', async () => {
    const res = await http().post(`${API}/auth/register`).send({
      email: `no-business-${suffix}@example.com`,
      phone: `+9194${suffix.slice(-8)}`,
      otpCode: '123456',
      password,
      role: 'PROVIDER',
      firstName: 'No',
      lastName: 'Business',
      latitude: 12.9716,
      longitude: 77.5946,
    });
    expect(res.status).toBe(400);
  });

  it('rejects a password without a letter and a number', async () => {
    const res = await http().post(`${API}/auth/register`).send({
      email: `weak-${suffix}@example.com`,
      phone: `+9195${suffix.slice(-8)}`,
      otpCode: '123456',
      password: 'passwordonly',
      role: 'CUSTOMER',
      firstName: 'Weak',
      lastName: 'Password',
    });
    expect(res.status).toBe(400);
  });

  it('rejects invalid route ids before they reach the database', async () => {
    const customer = await register('badid', 'CUSTOMER');
    const res = await http()
      .get(`${API}/damage-requests/${encodeURIComponent('bad id!')}`)
      .set('Authorization', `Bearer ${customer.accessToken}`);
    expect(res.status).toBe(400);
  });

  it('rejects negative quotation amounts', async () => {
    const customer = await register('quoteowner', 'CUSTOMER');
    const provider = await register('quoteprovider', 'PROVIDER');

    await prisma.providerProfile.update({
      where: { id: provider.profileId! },
      data: { verificationStatus: 'VERIFIED' },
    });

    const created = await http()
      .post(`${API}/damage-requests`)
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .send({
        category: 'REPAIR',
        title: 'Clutch replacement',
        description: 'Clutch slips under acceleration.',
        address: 'Koramangala, Bengaluru',
        latitude: 12.9352,
        longitude: 77.6245,
        urgency: 'NORMAL',
        mediaUrls: [],
        damagePhotos: [],
      });
    expect(created.status).toBe(201);

    const res = await http()
      .post(`${API}/damage-requests/${created.body.id}/quotations`)
      .set('Authorization', `Bearer ${provider.accessToken}`)
      .send({
        partsCost: -500,
        labourCost: 1000,
        warrantyDays: 30,
        etaDescription: 'Same day',
      });
    expect(res.status).toBe(400);
  });

  it('invalidates refresh tokens on rotation and after logout', async () => {
    const session = await register('refresh', 'CUSTOMER');

    const rotated = await http()
      .post(`${API}/auth/refresh`)
      .send({ refreshToken: session.refreshToken });
    expect(rotated.status).toBe(201);

    // Replaying the rotated token revokes the family.
    const replay = await http()
      .post(`${API}/auth/refresh`)
      .send({ refreshToken: session.refreshToken });
    expect(replay.status).toBe(401);

    // The newly issued token is revoked by the replay detection above.
    const afterReplay = await http()
      .post(`${API}/auth/refresh`)
      .send({ refreshToken: rotated.body.refreshToken });
    expect(afterReplay.status).toBe(401);
  });

  it('revokes the refresh token on logout', async () => {
    const session = await register('logout', 'CUSTOMER');

    const logout = await http()
      .post(`${API}/auth/logout`)
      .set('Authorization', `Bearer ${session.accessToken}`)
      .send({ refreshToken: session.refreshToken });
    expect([200, 201, 204]).toContain(logout.status);

    const res = await http()
      .post(`${API}/auth/refresh`)
      .send({ refreshToken: session.refreshToken });
    expect(res.status).toBe(401);
  });
});

/**
 * H5 with the Redis limiter (the path production uses when REDIS_URL is set).
 * Needs a Redis: set TEST_REDIS_URL (CI provides one); skipped otherwise.
 */
const testRedisUrl = process.env.TEST_REDIS_URL;
(testRedisUrl ? describe : describe.skip)('OTP send limits (Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: Redis;
  let seq = 0;
  const http = () => request(app.getHttpServer());
  const newPhone = () => `+9192${String(Date.now()).slice(-6)}${String(seq++).padStart(2, '0')}`;
  const keys = (phone: string) => ({
    cooldown: `weyro:otp:send:cooldown:${phone}`,
    phone: `weyro:otp:send:phone:${phone}`,
    global: `weyro:otp:send:global:new:${Math.floor(Date.now() / 3_600_000)}`,
  });
  const cleanup = async (phone: string) => {
    const k = keys(phone);
    const daily = await redis.keys(`weyro:otp:send:daily:${phone}:*`);
    await redis.del(k.cooldown, k.phone, k.global, ...daily);
    await prisma.otpSend.deleteMany({ where: { phone } });
    await prisma.oTP.deleteMany({ where: { phone } });
  };

  beforeAll(async () => {
    redis = new Redis(testRedisUrl!, { maxRetriesPerRequest: 2 });
    await redis.ping();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(REDIS_CLIENT)
      .useValue(redis)
      // AppModule builds its Redis throttler storage once at import, so the app
      // closed by the block above already disconnected it. Use a fresh one.
      .overrideProvider(getStorageToken())
      .useValue(new ThrottlerStorageService())
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
    redis?.disconnect();
  });

  it('H5 (Redis): a second send within 30s is refused and only the first is logged in otp_sends', async () => {
    const phone = newPhone();
    try {
      const first = await http().post(`${API}/auth/send-otp`).send({ phone, purpose: 'login' });
      expect(first.status).toBe(201);
      const second = await http().post(`${API}/auth/send-otp`).send({ phone, purpose: 'login' });
      expect(second.status).toBe(429);
      expect(await prisma.otpSend.count({ where: { phone } })).toBe(1);
      // Counted per number and requester (audit #27), and per number overall.
      const daily = await redis.keys(`weyro:otp:send:daily:${phone}:*`);
      expect(daily).toHaveLength(1);
      expect(await redis.get(daily[0])).toBe('1');
      expect(await redis.get(keys(phone).phone)).toBe('1');
    } finally {
      await cleanup(phone);
    }
  });

  it('H5 (Redis): a send is refused when the number already had its 15 codes today', async () => {
    const phone = newPhone();
    try {
      await redis.set(keys(phone).phone, '15', 'EX', 86400);
      await redis.del(keys(phone).cooldown);
      const res = await http().post(`${API}/auth/send-otp`).send({ phone, purpose: 'login' });
      expect(res.status).toBe(429);
      expect(await prisma.oTP.count({ where: { phone } })).toBe(0);
    } finally {
      await cleanup(phone);
    }
  });

  it('one IP is capped across different numbers (Redis, shared by all servers)', async () => {
    const phones = [newPhone(), newPhone(), newPhone()];
    const ipKeys = await redis.keys('weyro:otp:send:ip:*');
    if (ipKeys.length) await redis.del(...ipKeys);
    const saved = env.OTP_IP_HOURLY_CAP;
    (env as { OTP_IP_HOURLY_CAP: number }).OTP_IP_HOURLY_CAP = 2;
    try {
      for (const phone of phones.slice(0, 2)) {
        expect((await http().post(`${API}/auth/send-otp`).send({ phone, purpose: 'login' })).status).toBe(201);
      }
      const third = await http().post(`${API}/auth/send-otp`).send({ phone: phones[2], purpose: 'login' });
      expect(third.status).toBe(429);
      expect(third.body.message).toMatch(/from this network/);
      expect(await prisma.oTP.count({ where: { phone: phones[2] } })).toBe(0);
    } finally {
      (env as { OTP_IP_HOURLY_CAP: number }).OTP_IP_HOURLY_CAP = saved;
      for (const phone of phones) await cleanup(phone);
      const left = await redis.keys('weyro:otp:send:ip:*');
      if (left.length) await redis.del(...left);
    }
  });

  it('login lock (Redis): 10 wrong passwords lock the account from that network, even with the right one', async () => {
    const email = `e2e-lock-${Date.now()}@example.com`;
    const user = await prisma.user.create({
      data: {
        email, phone: newPhone(), role: 'CUSTOMER', phoneVerified: true,
        passwordHash: await bcrypt.hash('LockRight123!', 4),
        customerProfile: { create: { firstName: 'Lock', lastName: 'Test' } },
      },
    });
    const key = `weyro:login:fail:${createHash('sha256').update(email).digest('hex')}`;
    try {
      for (let i = 0; i < 10; i++) {
        expect((await http().post(`${API}/auth/login`).send({ emailOrPhone: email, password: 'Wrong123!' })).status).toBe(401);
      }
      // Counted per identifier on this network (lifecycle #14) and per identifier overall.
      const pair = await redis.keys(`${key}:*`);
      expect(pair).toHaveLength(1);
      expect(await redis.get(pair[0])).toBe('10');
      expect(await redis.get(key)).toBe('10');
      const locked = await http().post(`${API}/auth/login`).send({ emailOrPhone: email, password: 'LockRight123!' });
      expect(locked.status).toBe(429);
      expect(locked.body.message).toMatch(/Too many failed attempts/);
      await redis.del(pair[0]); // the lock lifting (15 min in real life)
      expect((await http().post(`${API}/auth/login`).send({ emailOrPhone: email, password: 'LockRight123!' })).status).toBe(201);
    } finally {
      const left = await redis.keys(`${key}*`);
      if (left.length) await redis.del(...left);
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
  });

  it('H5 (Redis): sends are refused with 503 once the global hourly cap is reached', async () => {
    const phone = newPhone();
    try {
      await redis.set(keys(phone).global, String(env.OTP_GLOBAL_HOURLY_CAP), 'EX', 3660);
      const res = await http().post(`${API}/auth/send-otp`).send({ phone, purpose: 'login' });
      expect(res.status).toBe(503);
      expect(await prisma.otpSend.count({ where: { phone } })).toBe(0);
    } finally {
      await cleanup(phone);
    }
  });

  it('H8 (Redis): new numbers at their hourly cap do not lock out registered users', async () => {
    const stranger = newPhone();
    const member = newPhone();
    const memberUser = await prisma.user.create({ data: { phone: member, passwordHash: '', phoneVerified: true } });
    try {
      await redis.set(keys(stranger).global, String(env.OTP_GLOBAL_HOURLY_CAP), 'EX', 3660);
      expect((await http().post(`${API}/auth/send-otp`).send({ phone: stranger, purpose: 'login' })).status).toBe(503);
      const res = await http().post(`${API}/auth/send-otp`).send({ phone: member, purpose: 'login' });
      expect(res.status).toBe(201);
      expect(await prisma.otpSend.findFirst({ where: { phone: member } })).toMatchObject({ knownUser: true });
    } finally {
      await cleanup(stranger);
      await cleanup(member);
      await redis.del(`weyro:otp:send:global:known:${Math.floor(Date.now() / 3_600_000)}`);
      await prisma.user.delete({ where: { id: memberUser.id } }).catch(() => undefined);
    }
  });
});
