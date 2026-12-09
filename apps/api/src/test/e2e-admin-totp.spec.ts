/**
 * H1: admin accounts need password + authenticator code; an SMS code alone never opens one.
 * Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import * as crypto from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { env } from '../config/env.config';
import { totpAt } from '../common/auth/totp';
import { seedRegisterOtp } from './otp-helper';

describe('Admin 2-step login (Postgres)', () => {
  const API = '/api/v1';
  const phone = `+9175${String(Date.now()).slice(-8)}`;
  const password = 'AdminTotp123!';
  let app: INestApplication;
  let prisma: PrismaService;
  let userId: string;
  const http = () => request(app.getHttpServer());
  const login = (totpCode?: string) =>
    http().post(`${API}/auth/login`).send({ emailOrPhone: phone, password, ...(totpCode ? { totpCode } : {}) });
  const step = () => Math.floor(Date.now() / 30_000);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    const res = (await app.get(AuthService).register({
      email: `e2e-admin-totp-${phone.slice(-8)}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone), password, role: 'CUSTOMER', firstName: 'Admin', lastName: 'Totp',
    } as never)) as { user: { id: string } };
    userId = res.user.id;
    await prisma.user.update({ where: { id: userId }, data: { role: 'ADMIN' } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => undefined);
    await app.close();
  });

  it('enrols on first login, then needs a fresh code every time', async () => {
    // Password alone: no tokens, setup secret returned.
    const first = await login();
    expect(first.status).toBe(401);
    expect(first.body).toMatchObject({ code: 'TOTP_SETUP_REQUIRED' });
    expect(first.body.accessToken).toBeUndefined();
    const secret: string = first.body.details.totpSecret;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(first.body.details.otpauthUrl).toContain(`secret=${secret}`);

    // Same secret on a retry before enrolment (no reshuffle that would break a half-done setup).
    expect((await login()).body.details.totpSecret).toBe(secret);

    // Wrong code: refused, still not enrolled.
    const wrong = await login(totpAt(secret, step() + 5));
    expect(wrong.status).toBe(401);
    expect((await prisma.user.findUnique({ where: { id: userId } }))!.totpEnabledAt).toBeNull();

    // Correct code: tokens, enrolled, secret never in the response.
    const code = totpAt(secret, step());
    const ok = await login(code);
    expect(ok.status).toBe(201);
    expect(ok.body.accessToken).toBeTruthy();
    expect(JSON.stringify(ok.body)).not.toContain(secret);
    expect((await prisma.user.findUnique({ where: { id: userId } }))!.totpEnabledAt).not.toBeNull();

    // The same code can't be used twice.
    const replay = await login(code);
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe('TOTP_INVALID');

    // After enrolment the secret is never handed out again.
    const noCode = await login();
    expect(noCode.status).toBe(401);
    expect(noCode.body).toMatchObject({ code: 'TOTP_REQUIRED' });
    expect(noCode.body.details).toBeUndefined();

    // /auth/me doesn't leak it either.
    const me = await http().get(`${API}/auth/me`).set({ Authorization: `Bearer ${ok.body.accessToken}` });
    expect(me.status).toBe(200);
    expect(JSON.stringify(me.body)).not.toContain(secret);
    expect(me.body.totpLastStep).toBeUndefined();
  });

  it('refuses SMS-code login for an admin account', async () => {
    const code = '654321';
    await prisma.oTP.upsert({
      where: { phone },
      update: {
        code: crypto.createHmac('sha256', env.OTP_HASH_SECRET).update(`${phone}:${code}`).digest('hex'),
        purpose: 'login', attempts: 0, expiresAt: new Date(Date.now() + 600_000), verifiedAt: null,
      },
      create: {
        phone, purpose: 'login', expiresAt: new Date(Date.now() + 600_000),
        code: crypto.createHmac('sha256', env.OTP_HASH_SECRET).update(`${phone}:${code}`).digest('hex'),
      },
    });
    const res = await http().post(`${API}/auth/verify-otp`).send({ phone, code, purpose: 'login' });
    expect(res.status).toBe(401);
    expect(res.body.accessToken).toBeUndefined();
  });
});
