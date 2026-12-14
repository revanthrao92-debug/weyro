/**
 * Security review M3/M4/M6/M7/M10. Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import * as crypto from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { env } from '../config/env.config';
import { ReleasePaymentSchema } from '@weyro/validation';
import { seedRegisterOtp } from './otp-helper';

describe('Session hardening (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const password = 'Harden123!';

  const register = async (role: 'CUSTOMER' | 'PROVIDER' = 'CUSTOMER') => {
    const phone = `+9177${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-hard-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone), password, role,
      firstName: 'Hard', lastName: 'En',
      ...(role === 'PROVIDER' ? { providerType: 'GARAGE', businessName: `Hard Garage ${seq}`, address: 'Kondapur', latitude: 17.46, longitude: 78.36 } : {}),
    } as never)) as { accessToken: string; refreshToken: string; user: { id: string } };
    users.push(res.user.id);
    return { ...res, phone };
  };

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

  it('M3: a password reset also ends access tokens already handed out', async () => {
    const u = await register();
    expect((await http().get(`${API}/auth/me`).set({ Authorization: `Bearer ${u.accessToken}` })).status).toBe(200);
    const code = '246810';
    await prisma.oTP.upsert({
      where: { phone: u.phone },
      update: { code: crypto.createHmac('sha256', env.OTP_HASH_SECRET).update(`${u.phone}:${code}`).digest('hex'), purpose: 'reset_password', attempts: 0, expiresAt: new Date(Date.now() + 600_000), verifiedAt: null },
      create: { phone: u.phone, purpose: 'reset_password', expiresAt: new Date(Date.now() + 600_000), code: crypto.createHmac('sha256', env.OTP_HASH_SECRET).update(`${u.phone}:${code}`).digest('hex') },
    });
    const reset = await http().post(`${API}/auth/reset-password`).send({ phone: u.phone, code, newPassword: 'NewHarden123!' });
    expect(reset.status).toBe(201);
    expect((await http().get(`${API}/auth/me`).set({ Authorization: `Bearer ${u.accessToken}` })).status).toBe(401);
  });

  it('M4: two clients refreshing one token at once end the whole login, winner included', async () => {
    const u = await register();
    const [a, b] = await Promise.all([
      http().post(`${API}/auth/refresh`).send({ refreshToken: u.refreshToken }),
      http().post(`${API}/auth/refresh`).send({ refreshToken: u.refreshToken }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses[1]).toBe(401); // at least one lost
    const winner = [a, b].find((r) => r.status === 201);
    if (winner) {
      // The winner's new refresh token is dead too.
      expect((await http().post(`${API}/auth/refresh`).send({ refreshToken: winner.body.refreshToken })).status).toBe(401);
    }
  });

  // These two call AuthService.refreshToken directly: /auth/refresh is throttled to 10/min per IP, and
  // with REDIS_URL every e2e suite shares that counter (same reason the helpers register via the service).
  it('logout with a token a copy already rotated ends the copy\'s login too', async () => {
    const u = await register();
    const auth = app.get(AuthService);
    const me = (token: string) => http().get(`${API}/auth/me`).set({ Authorization: `Bearer ${token}` });
    // A thief rotates a copy of the refresh token first.
    const stolen = await auth.refreshToken(u.refreshToken);
    // The owner signs out with the (now rotated) token they still hold.
    const out = await http().post(`${API}/auth/logout`).set({ Authorization: `Bearer ${u.accessToken}` }).send({ refreshToken: u.refreshToken });
    expect(out.status).toBe(201);
    await expect(auth.refreshToken(stolen.refreshToken)).rejects.toThrow();
    expect((await me(stolen.accessToken)).status).toBe(401);
  });

  it('ending one stolen login leaves the user\'s other devices signed in', async () => {
    const u = await register();
    const auth = app.get(AuthService);
    const me = (token: string) => http().get(`${API}/auth/me`).set({ Authorization: `Bearer ${token}` });
    // A second device: its own login (own token family).
    const tablet = await http().post(`${API}/auth/login`).send({ emailOrPhone: u.phone, password });
    expect(tablet.status).toBe(201);
    // The phone's login is replayed (reuse detected): only that login ends.
    await auth.refreshToken(u.refreshToken);
    await expect(auth.refreshToken(u.refreshToken)).rejects.toThrow('reuse detected');
    expect((await me(tablet.body.accessToken)).status).toBe(200);
    expect((await auth.refreshToken(tablet.body.refreshToken)).accessToken).toBeTruthy();
  });

  it('refresh-token reuse also ends the access token the thief already holds', async () => {
    const u = await register();
    const auth = app.get(AuthService);
    const thief = await auth.refreshToken(u.refreshToken);
    // The owner's app presents the old token: reuse detected.
    await expect(auth.refreshToken(u.refreshToken)).rejects.toThrow('reuse detected');
    expect((await http().get(`${API}/auth/me`).set({ Authorization: `Bearer ${thief.accessToken}` })).status).toBe(401);
  });

  it('M6: a soft-deleted account cannot log in or refresh, even if still marked active', async () => {
    const u = await register();
    await prisma.user.update({ where: { id: u.user.id }, data: { deletedAt: new Date() } });
    expect((await http().post(`${API}/auth/login`).send({ emailOrPhone: u.phone, password })).status).toBe(401);
    expect((await http().post(`${API}/auth/refresh`).send({ refreshToken: u.refreshToken })).status).toBe(401);
  });

  it('M7: saving a business profile returns the cleaned profile, not the raw row', async () => {
    const g = await register('PROVIDER');
    await prisma.providerProfile.updateMany({
      where: { userId: g.user.id },
      data: { auditorNotes: 'internal note', verifiedBy: 'admin-x', verificationDocuments: { gst: 'kyc/secret-key.jpg' } },
    });
    const res = await http().patch(`${API}/providers/me`).set({ Authorization: `Bearer ${g.accessToken}` }).send({ description: 'Body and paint work' });
    expect(res.status).toBe(200);
    expect(res.body.description).toBe('Body and paint work');
    expect(res.body.submittedDocuments).toEqual(['gst']);
    expect(JSON.stringify(res.body)).not.toMatch(/internal note|admin-x|secret-key/);
  });

  it('M10: a payout reference must look like a real transfer reference', () => {
    const base = { bookingId: crypto.randomUUID() };
    for (const ref of ['done', 'paid', 'x', 'ref with spaces 123']) {
      expect(ReleasePaymentSchema.safeParse({ ...base, payoutReference: ref }).success).toBe(false);
    }
    for (const ref of ['SBIN426012345678', '412345678901', 'pout_Ab12Cd34Ef56Gh']) {
      expect(ReleasePaymentSchema.safeParse({ ...base, payoutReference: ref }).success).toBe(true);
    }
  });
});
