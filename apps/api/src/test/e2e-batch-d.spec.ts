/**
 * Lifecycle audit Batch D (2026-12-19). Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import * as crypto from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { env } from '../config/env.config';
import { seedRegisterOtp } from './otp-helper';

describe('Lifecycle audit Batch D (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const users: string[] = [];
  const password = 'BatchD12345!';
  const http = () => request(app.getHttpServer());

  const register = async () => {
    const phone = `+9172${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-batchd-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone), password,
      role: 'CUSTOMER', firstName: 'Batch', lastName: 'D',
    } as never)) as { accessToken: string; refreshToken: string; user: { id: string } };
    users.push(res.user.id);
    return { ...res, phone };
  };
  const pushToken = () => `ExponentPushToken[batchd${suffix}${seq++}]`;
  const registerPush = (accessToken: string, token: string) =>
    http().post(`${API}/notifications/push-token`).set({ Authorization: `Bearer ${accessToken}` }).send({ token, deviceOs: 'android' });
  const seedOtp = (phone: string, purpose: string, code = '246810') =>
    prisma.oTP.upsert({
      where: { phone },
      update: { code: crypto.createHmac('sha256', env.OTP_HASH_SECRET).update(`${phone}:${code}`).digest('hex'), purpose, attempts: 0, expiresAt: new Date(Date.now() + 600_000), verifiedAt: null },
      create: { phone, purpose, expiresAt: new Date(Date.now() + 600_000), code: crypto.createHmac('sha256', env.OTP_HASH_SECRET).update(`${phone}:${code}`).digest('hex') },
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  it('#1: logging out removes the push token this login registered (not other devices)', async () => {
    const u = await register();
    const other = await app.get(AuthService).login({ emailOrPhone: u.phone, password } as never);
    const mine = pushToken();
    const theirs = pushToken();
    expect((await registerPush(u.accessToken, mine)).status).toBe(201);
    expect((await registerPush((other as { accessToken: string }).accessToken, theirs)).status).toBe(201);
    const out = await http().post(`${API}/auth/logout`).set({ Authorization: `Bearer ${u.accessToken}` }).send({ refreshToken: u.refreshToken });
    expect(out.status).toBe(201);
    expect(await prisma.pushToken.count({ where: { token: mine } })).toBe(0);
    expect(await prisma.pushToken.count({ where: { token: theirs } })).toBe(1);
  });

  it('#1: a password reset removes every push token of the account', async () => {
    const u = await register();
    const token = pushToken();
    expect((await registerPush(u.accessToken, token)).status).toBe(201);
    await seedOtp(u.phone, 'reset_password');
    const reset = await http().post(`${API}/auth/reset-password`).send({ phone: u.phone, code: '246810', newPassword: 'NewBatchD123!' });
    expect(reset.status).toBe(201);
    expect(await prisma.pushToken.count({ where: { userId: u.user.id } })).toBe(0);
  });

  it('#8: the next person signed in on a shared phone takes its push token over', async () => {
    const a = await register();
    const b = await register();
    const token = pushToken();
    expect((await registerPush(a.accessToken, token)).status).toBe(201);
    expect((await registerPush(b.accessToken, token)).status).toBe(201);
    expect(await prisma.pushToken.findUnique({ where: { token } })).toMatchObject({ userId: b.user.id });
  });

  it('#6: a refresh token of an account whose phone is not verified stops working', async () => {
    const u = await register();
    await prisma.user.update({ where: { id: u.user.id }, data: { phoneVerified: false } });
    await expect(app.get(AuthService).refreshToken(u.refreshToken)).rejects.toThrow('Invalid or expired refresh token');
  });

  it('#12: an SMS code never resets an ADMIN password', async () => {
    const u = await register();
    await prisma.user.update({ where: { id: u.user.id }, data: { role: 'ADMIN' } });
    await seedOtp(u.phone, 'reset_password');
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: u.user.id } })).passwordHash;
    const reset = await http().post(`${API}/auth/reset-password`).send({ phone: u.phone, code: '246810', newPassword: 'Hijack12345!' });
    expect(reset.status).toBe(400);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.user.id } })).passwordHash).toBe(before);
  });
});
