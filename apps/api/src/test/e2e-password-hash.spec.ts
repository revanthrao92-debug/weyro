/**
 * bcrypt cost 10 with upgrade on login (docs/LOAD_TEST.md): an account still holding a cost-12
 * hash logs in, its hash is re-made at cost 10, and it keeps working. Real database.
 * Excluded from `npm test`; run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService, BCRYPT_COST } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';

describe('Password hashing cost (Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  const suffix = `${Date.now()}`.slice(-8);
  const password = 'HashCost123!';
  const email = `e2e-hash-${suffix}@example.com`;
  let userId: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    auth = app.get(AuthService);
    const phone = `+9179${suffix}`;
    const res = await auth.register({
      email, phone, otpCode: await seedRegisterOtp(prisma, phone), password,
      role: 'CUSTOMER', firstName: 'Hash', lastName: 'Cost',
    } as never);
    userId = res.user.id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => undefined);
    await app.close();
  });

  it('new accounts are hashed at cost 10', async () => {
    const { passwordHash } = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(BCRYPT_COST).toBe(10);
    expect(bcrypt.getRounds(passwordHash)).toBe(10);
  });

  it('an old cost-12 hash is upgraded on a successful login only', async () => {
    const old = await bcrypt.hash(password, 12);
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: old } });

    await expect(auth.login({ emailOrPhone: email, password: 'WrongPass123!' } as never)).rejects.toThrow();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash).toBe(old);

    const ok = await auth.login({ emailOrPhone: email, password } as never);
    expect(ok.accessToken).toBeTruthy();
    const after = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash;
    expect(bcrypt.getRounds(after)).toBe(10);
    expect(after).not.toContain(password);

    // Still the same password, and no second re-hash.
    await expect(auth.login({ emailOrPhone: email, password } as never)).resolves.toBeTruthy();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash).toBe(after);
    await expect(auth.login({ emailOrPhone: email, password: 'WrongPass123!' } as never)).rejects.toThrow();
  });
});
