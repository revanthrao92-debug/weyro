/**
 * Security audit Batch B (2026-12-13). Real app + database. Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { generateTotpSecret, totpAt } from '../common/auth/totp';
import { seedRegisterOtp } from './otp-helper';

describe('Security audit Batch B (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let app: INestApplication;
  let prisma: PrismaService;
  const users: string[] = [];
  const http = () => request(app.getHttpServer());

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

  it('#7: a demoted admin loses the admin routes at once, not when the token expires', async () => {
    const phone = `+9174${suffix}1`;
    const password = 'BatchBAdmin123!';
    const reg = (await app.get(AuthService).register({
      email: `e2e-batchb-admin-${suffix}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone), password,
      role: 'CUSTOMER', firstName: 'Batch', lastName: 'Admin',
    } as never)) as { user: { id: string } };
    users.push(reg.user.id);
    const totpSecret = generateTotpSecret();
    await prisma.user.update({ where: { id: reg.user.id }, data: { role: 'ADMIN', totpSecret, totpEnabledAt: new Date() } });
    const login = await http().post(`${API}/auth/login`).send({
      emailOrPhone: phone, password, totpCode: totpAt(totpSecret, Math.floor(Date.now() / 30_000)),
    });
    expect(login.status).toBe(201);
    const asAdmin = { Authorization: `Bearer ${login.body.accessToken}` };
    expect((await http().get(`${API}/admin/overview`).set(asAdmin)).status).toBe(200);

    // Demoted in the database; the 15-minute token still says ADMIN.
    await prisma.user.update({ where: { id: reg.user.id }, data: { role: 'CUSTOMER' } });
    expect((await http().get(`${API}/admin/overview`).set(asAdmin)).status).toBe(401);
    // Also the admin routes that use only @Roles('ADMIN') (review 2026-12-14): payout release.
    expect((await http().post(`${API}/payments/release`).set(asAdmin).send({})).status).toBe(401);
  });

  it('#23: opening a business\'s KYC documents leaves an audit row naming the admin', async () => {
    const make = async (n: string, role: 'CUSTOMER' | 'PROVIDER') => {
      const phone = `+9174${suffix}${n}`;
      const reg = (await app.get(AuthService).register({
        email: `e2e-batchb-${n}-${suffix}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone), password: 'BatchBDocs123!',
        role, firstName: 'Batch', lastName: n,
        ...(role === 'PROVIDER' ? { providerType: 'GARAGE', businessName: `Docs Garage ${suffix}`, address: 'Kondapur', latitude: 17.46, longitude: 78.36 } : {}),
      } as never)) as { user: { id: string } };
      users.push(reg.user.id);
      return { id: reg.user.id, phone };
    };
    const admin = await make('2', 'CUSTOMER');
    const garage = await make('3', 'PROVIDER');
    const totpSecret = generateTotpSecret();
    await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN', totpSecret, totpEnabledAt: new Date() } });
    const profile = await prisma.providerProfile.update({
      where: { userId: garage.id },
      data: { verificationDocuments: { 'GST certificate': `verification-documents/${garage.id}/gst.pdf` } },
    });
    const login = await http().post(`${API}/auth/login`).send({
      emailOrPhone: admin.phone, password: 'BatchBDocs123!', totpCode: totpAt(totpSecret, Math.floor(Date.now() / 30_000)),
    });
    expect(login.status).toBe(201);

    const res = await http().get(`${API}/admin/providers/${profile.id}`).set({ Authorization: `Bearer ${login.body.accessToken}` });
    expect(res.status).toBe(200);
    const row = await prisma.auditLog.findFirst({ where: { action: 'provider.documents.view', entityId: profile.id } });
    expect(row).toMatchObject({ actorId: admin.id, actorRole: 'ADMIN' });
  });
});
