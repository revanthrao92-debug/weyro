import { AuthService, LOGIN_MAX_FAILURES, LOGIN_MAX_FAILURES_PER_ACCOUNT } from './auth.service';

/**
 * Lifecycle audit #14 (OWASP pattern): wrong passwords are counted per identifier AND network, so a
 * stranger can't lock the owner out from elsewhere; a per-identifier ceiling still bounds guessing.
 */
describe('AuthService login lock', () => {
  const login = (svc: AuthService, ip: string) =>
    svc.login({ emailOrPhone: 'owner@example.com', password: 'Wrong123!' } as never, ip);
  let service: AuthService;

  beforeEach(() => {
    const prisma: any = { user: { findFirst: jest.fn().mockResolvedValue(null) } };
    service = new AuthService(prisma, {} as never);
    jest.spyOn((service as unknown as { logger: { warn: unknown } }).logger, 'warn').mockImplementation(() => undefined);
  });

  it('locks the network that failed, not the owner on another network', async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
      await expect(login(service, '198.51.100.1')).rejects.toMatchObject({ status: 401 });
    }
    await expect(login(service, '198.51.100.1')).rejects.toMatchObject({ status: 429 });
    // The owner, elsewhere, still gets a normal answer (401 here only because the password is wrong).
    await expect(login(service, '203.0.113.9')).rejects.toMatchObject({ status: 401 });
  });

  it('a per-account ceiling across networks still stops spread-out guessing', async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES_PER_ACCOUNT; i++) {
      await expect(login(service, `198.51.100.${i % 200}`)).rejects.toBeDefined();
    }
    await expect(login(service, '203.0.113.9')).rejects.toMatchObject({ status: 429 });
  }, 120_000); // every wrong password runs the real bcrypt compare (constant time), on purpose
});

/** Lifecycle audit #10: the code-attempt window is per number AND network, with a per-number ceiling. */
describe('AuthService verify-otp window', () => {
  const verify = (svc: AuthService, ip: string) =>
    svc.verifyOtp({ phone: '+919876500111', code: '123456', purpose: 'login' } as never, ip);
  const tooMany = /Too many verification attempts/;
  let service: AuthService;

  beforeEach(() => {
    const prisma: any = { oTP: { findUnique: jest.fn().mockResolvedValue(null) } };
    service = new AuthService(prisma, {} as never);
  });

  it('a stranger filling one network\'s window does not block the owner elsewhere', async () => {
    for (let i = 0; i < 10; i++) await expect(verify(service, '198.51.100.1')).rejects.not.toThrow(tooMany);
    await expect(verify(service, '198.51.100.1')).rejects.toThrow(tooMany);
    await expect(verify(service, '203.0.113.9')).rejects.not.toThrow(tooMany);
  });

  it('the number still gets at most 30 attempts a minute across networks', async () => {
    for (let i = 0; i < 30; i++) await expect(verify(service, `198.51.100.${i}`)).rejects.not.toThrow(tooMany);
    await expect(verify(service, '203.0.113.9')).rejects.toThrow(tooMany);
  });
});
