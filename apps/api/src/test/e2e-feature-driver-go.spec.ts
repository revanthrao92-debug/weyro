/**
 * Feature flag FEATURE_DRIVER_GO: while off, every Driver Go endpoint answers 404 (logged in or not);
 * switched on, the same endpoints work as before. Real app + database.
 * Excluded from `npm test`; run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { env } from '../config/env.config';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';

describe('Driver Go feature flag (Postgres)', () => {
  const API = '/api/v1';
  const flag = env as { FEATURE_DRIVER_GO: boolean };
  const saved = flag.FEATURE_DRIVER_GO;
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let userId: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    const phone = `+9171${String(Date.now()).slice(-8)}`;
    const res = await app.get(AuthService).register({
      email: `e2e-flag-${Date.now()}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone),
      password: 'FlagTest123!', role: 'CUSTOMER', firstName: 'Flag', lastName: 'Test',
    } as never);
    token = res.accessToken;
    userId = res.user.id;
  });

  afterAll(async () => {
    flag.FEATURE_DRIVER_GO = saved;
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => undefined);
    await app.close();
  });

  it('off: customer and driver endpoints answer 404, even without a login', async () => {
    flag.FEATURE_DRIVER_GO = false;
    for (const path of ['/driver-go/bookings', '/driver-go/drivers?lat=17.4&lng=78.4', '/driver-go/me', '/driver-go/jobs']) {
      expect((await http().get(API + path).set('Authorization', `Bearer ${token}`)).status).toBe(404);
      expect((await http().get(API + path)).status).toBe(404); // not 401: the route looks absent
    }
    expect((await http().post(`${API}/driver-go/bookings`).set('Authorization', `Bearer ${token}`).send({})).status).toBe(404);
    // Everything else is untouched.
    expect((await http().get(`${API}/bookings`).set('Authorization', `Bearer ${token}`)).status).toBe(200);
  });

  it('on: the same endpoints work as before', async () => {
    flag.FEATURE_DRIVER_GO = true;
    const res = await http().get(`${API}/driver-go/bookings`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('items');
    expect((await http().get(`${API}/driver-go/bookings`)).status).toBe(401); // normal login rule again
  });
});
