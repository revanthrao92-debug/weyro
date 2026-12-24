import { base32Encode, totpAt } from '../../common/auth/totp';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { AuthService, otpRequester } from './auth.service';
import { env } from '../../config/env.config';

/**
 * C1/C2 remediation tests:
 *  1. The OTP code must NEVER be logged (log spy scans every call).
 *  2. Attempt counting must be atomic — the conditional `updateMany` gate
 *     (`attempts < maxAttempts`) is the only increment path, so a concurrent
 *     wrong-guess race cannot bypass the lockout.
 *  3. Stored codes are HMAC hashes, never plaintext.
 */

const DEV_OTP_SECRET = env.OTP_HASH_SECRET;

describe('AuthService – OTP security hardening', () => {
  let service: AuthService;
  let mockPrisma: any;
  let mockJwt: any;
  let loggerSpy: jest.SpyInstance;

  const validHash = (phone: string, code: string) =>
    crypto
      .createHmac('sha256', DEV_OTP_SECRET)
      .update(`${phone}:${code}`)
      .digest('hex');

  beforeEach(() => {
    mockPrisma = {
      oTP: {
        findUnique: jest.fn(),
        create: jest.fn(),
        upsert: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
        update: jest.fn(),
      },
      refreshToken: {
        create: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn(),
      },
      pushToken: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      otpSend: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn((arg) =>
        Array.isArray(arg) ? Promise.all(arg) : arg(mockPrisma),
      ),
    };

    mockJwt = {
      signAsync: jest
        .fn()
        .mockImplementation((payload) => Promise.resolve(`jwt_${payload.sub}`)),
      verifyAsync: jest.fn(),
    };

    service = new AuthService(mockPrisma, mockJwt);

    loggerSpy = jest.spyOn((service as unknown as { logger: { log: unknown } }).logger, 'log');
    loggerSpy.mockImplementation(() => undefined);
  });

  afterEach(() => {
    loggerSpy.mockRestore();
  });

  describe('staging shows the sign-up code on screen', () => {
    const phone = '+919000000009';
    const saved = { ...env };
    const staging = { NODE_ENV: 'production', APP_ENV: 'staging', SMS_PROVIDER: 'console', OTP_DEBUG_ECHO: 'false' };
    const send = (purpose: string) => service.sendOtp({ phone, purpose } as never) as Promise<{ code?: string }>;

    beforeEach(() => {
      Object.assign(env, staging);
      mockPrisma.user.findUnique.mockResolvedValue(null);
      jest.spyOn((service as any).smsGateway, 'sendOtp').mockResolvedValue(undefined);
    });
    afterEach(() => {
      Object.assign(env, saved, { APP_ENV: saved.APP_ENV });
    });

    it('returns the stored code for a number with no account', async () => {
      const { code } = await send('register');
      expect(code).toMatch(/^\d{6}$/);
      expect(mockPrisma.oTP.upsert.mock.calls[0][0].create.code).toBe(validHash(phone, code!));
    });

    it('never returns it for a number that has an account (the code would open that account)', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1' });
      expect(await send('register')).not.toHaveProperty('code');
    });

    it.each(['login', 'reset_password'])('never returns a %s code', async (purpose) => {
      expect(await send(purpose)).not.toHaveProperty('code');
    });

    it.each([
      ['real production', { APP_ENV: undefined }],
      ['staging with real SMS', { SMS_PROVIDER: 'msg91' }],
    ])('never returns it on %s', async (_name, override) => {
      Object.assign(env, override);
      expect(await send('register')).not.toHaveProperty('code');
    });
  });

  describe('C2 – atomic attempt gating', () => {
    it('increments attempts via conditional updateMany (attempts < maxAttempts), never a plain update', async () => {
      const phone = '+919000000001';
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'u1',
        role: 'CUSTOMER',
        phone,
        email: `${phone}@weyro.in`,
        phoneVerified: true,
        customerProfile: { firstName: 'C' },
        providerProfile: null,
      });

      await service.verifyOtp({ phone, code: '123456', purpose: 'login' } as never);

      expect(mockPrisma.oTP.updateMany).toHaveBeenCalledWith({
        where: { phone, verifiedAt: null, attempts: { lt: 5 } },
        data: { attempts: { increment: 1 } },
      });
      // The old non-atomic read-then-increment attempt path must be gone —
      // `update` is only allowed for the final verifiedAt stamp.
      const updateWithAttempts = (mockPrisma.oTP.update as jest.Mock).mock.calls.filter(
        (call: unknown) => JSON.stringify(call).includes('attempts'),
      );
      expect(updateWithAttempts).toHaveLength(0);
    });

    it('locks out and invalidates when the ceiling is hit concurrently (gate returns 0 rows)', async () => {
      const phone = '+919000000002';
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        attempts: 5,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });
      // Simulate the race LOST: the conditional gate matches no rows.
      mockPrisma.oTP.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.verifyOtp({ phone, code: '123456' } as never),
      ).rejects.toThrow('Maximum OTP verification attempts exceeded');

      expect(mockPrisma.oTP.deleteMany).toHaveBeenCalledWith({
        where: { phone, verifiedAt: null },
      });
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('locks out after consuming exactly maxAttempts sequential failures', async () => {
      const phone = '+919000000003';
      const maxAttempts = 5;
      let attempts = 0;

      mockPrisma.oTP.findUnique.mockImplementation(() => ({
        phone,
        code: validHash(phone, '123456'),
        attempts,
        maxAttempts,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      }));
      // Wrong guesses only; the atomic gate increments until the ceiling.
      mockPrisma.oTP.updateMany.mockImplementation(() => {
        if (attempts < maxAttempts) {
          attempts += 1;
          return Promise.resolve({ count: 1 });
        }
        return Promise.resolve({ count: 0 });
      });

      for (let i = 0; i < maxAttempts; i += 1) {
        await expect(
          service.verifyOtp({ phone, code: '000000' } as never),
        ).rejects.toThrow('Invalid OTP code');
      }

      // Next attempt: ceiling reached → lockout (NOT a generic invalid-code)
      await expect(
        service.verifyOtp({ phone, code: '000000' } as never),
      ).rejects.toThrow('Maximum OTP verification attempts exceeded');
      expect(mockPrisma.oTP.deleteMany).toHaveBeenCalledWith({
        where: { phone, verifiedAt: null },
      });
    });
  });

  describe('account state gate', () => {
    it('refuses to mint tokens for an inactive user', async () => {
      const phone = '+919000000009';
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u9',
        role: 'CUSTOMER',
        phone,
        email: 'u9@example.com',
        isActive: false,
        deletedAt: null,
        customerProfile: { id: 'c9' },
        providerProfile: null,
      });

      await expect(
        service.verifyOtp({ phone, code: '123456' } as never),
      ).rejects.toThrow('This account is disabled');
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
      expect(mockJwt.signAsync).not.toHaveBeenCalled();
    });

    it('binds an OTP to its issued purpose when both are supplied', async () => {
      const phone = '+919000000010';
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        purpose: 'reset_password',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });

      await expect(
        service.verifyOtp({ phone, code: '123456', purpose: 'login' } as never),
      ).rejects.toThrow('OTP is not valid for this action');
      expect(mockPrisma.oTP.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('password reset OTP verification', () => {
    it('accepts a correctly hashed reset code and updates the password', async () => {
      const phone = '+919000000011';
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        purpose: 'reset_password',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u11',
        role: 'CUSTOMER',
        phone,
        isActive: true,
      });
      mockPrisma.$transaction.mockImplementation((arg: any) =>
        Promise.resolve(Array.isArray(arg) ? arg : arg(mockPrisma)),
      );

      const result = await service.resetPassword({
        phone,
        code: '123456',
        newPassword: 'NewPass123!',
      } as never);

      expect(result.status).toBe('reset');
      // The reset code proves the phone: it is marked verified, so the new password can log in.
      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { passwordHash: expect.any(String), phoneVerified: true } }),
      );
      expect(mockPrisma.oTP.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { verifiedAt: expect.any(Date) } }),
      );
    });

    it('rejects a plaintext code that does not match the stored hash', async () => {
      const phone = '+919000000012';
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        purpose: 'reset_password',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });

      await expect(
        service.resetPassword({
          phone,
          code: '000000',
          newPassword: 'NewPass123!',
        } as never),
      ).rejects.toThrow('Invalid OTP code');
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('C1 – the OTP code never reaches logs', () => {
    it('does not log the code during send or verification', async () => {
      const phone = '+919000000004';
      const code = '654321';

      await service.sendOtp({ phone, purpose: 'login' } as never);

      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, code),
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'u4',
        role: 'CUSTOMER',
        phone,
        email: `${phone}@weyro.in`,
        phoneVerified: true,
        customerProfile: { firstName: 'C' },
        providerProfile: null,
      });

      await service.verifyOtp({ phone, code } as never);

      for (const call of loggerSpy.mock.calls) {
        expect(String(call.join(' '))).not.toContain(code);
      }
    });

    it('the gateway receives the exact code that is hashed and stored', async () => {
      const sendSpy = jest.spyOn(
        (service as unknown as { smsGateway: { sendOtp: unknown } }).smsGateway,
        'sendOtp',
      );
      const phone = '+919000000005';
      await service.sendOtp({ phone, purpose: 'login' } as never);

      expect(sendSpy).toHaveBeenCalledTimes(1);
      const [to, code] = sendSpy.mock.calls[0] as [string, string];
      expect(to).toBe(phone);
      // 6 digits, and it is the very code whose HMAC was persisted.
      expect(code).toMatch(/^[0-9]{6}$/);
      const stored = (mockPrisma.oTP.upsert as jest.Mock).mock.calls[0][0].create.code;
      expect(stored).toBe(validHash(phone, code));
    });

    it('H2 – codes come from a CSPRNG (never Math.random) and stay in 100000–999999', async () => {
      const randomSpy = jest.spyOn(Math, 'random');
      const sendSpy = jest.spyOn(
        (service as unknown as { smsGateway: { sendOtp: unknown } }).smsGateway,
        'sendOtp',
      );
      for (let i = 0; i < 25; i++) {
        mockPrisma.oTP.findUnique.mockResolvedValue(null);
        await service.sendOtp({ phone: `+9190000001${String(i).padStart(2, '0')}`, purpose: 'login' } as never);
      }
      expect(randomSpy).not.toHaveBeenCalled();
      for (const [, code] of sendSpy.mock.calls as [string, string][]) {
        expect(Number(code)).toBeGreaterThanOrEqual(100000);
        expect(Number(code)).toBeLessThanOrEqual(999999);
      }
      randomSpy.mockRestore();
    });
  });

  describe('C1 – stored code is hashed, never plaintext', () => {
    it('upsert writes an HMAC hash (64 hex chars), not the 6-digit code', async () => {
      const upsert = mockPrisma.oTP.upsert as jest.Mock;
      await service.sendOtp({ phone: '+919000000006', purpose: 'login' } as never);

      const arg = upsert.mock.calls[0][0];
      expect(arg.create.code).toMatch(/^[a-f0-9]{64}$/);
      expect(arg.create.code).not.toMatch(/^[0-9]{6}$/);
    });

    it('hash binds phone AND code (deterministic + phone-specific)', () => {
      const h1 = validHash('+919000000006', '111222');
      expect(validHash('+919000000006', '111222')).toBe(h1); // deterministic
      expect(validHash('+919000000007', '111222')).not.toBe(h1); // phone-bound
      // timingSafeEqual path rejects wrong codes
      const stored = validHash('+919000000008', '123456');
      expect(
        stored === validHash('+919000000008', '123457'),
      ).toBe(false);
    });
  });

  describe('H1 – account pre-takeover via unverified phone', () => {
    const phone = '+919876543210';

    const attackerRow = {
      id: 'attacker-claimed',
      email: 'attacker@example.com',
      phone,
      passwordHash: '$2b$12$attackerhash',
      role: 'CUSTOMER',
      isActive: true,
      deletedAt: null,
      phoneVerified: false,
      customerProfile: { id: 'cp1' },
      providerProfile: null,
    };

    it("victim's OTP login clears the attacker's password and revokes their refresh tokens", async () => {
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        purpose: 'login',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });
      mockPrisma.user.findUnique.mockResolvedValue(attackerRow);

      const result = await service.verifyOtp({ phone, code: '123456', purpose: 'login' } as never);

      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: attackerRow.id },
        data: { phoneVerified: true, passwordHash: '' },
      });
      // Revocation happens before the victim's new token pair is minted.
      const revoke = (mockPrisma.refreshToken.updateMany as jest.Mock).mock.calls[0][0];
      expect(revoke.where).toEqual({ userId: attackerRow.id, revokedAt: null });
      expect(revoke.data.revokedAt).toBeInstanceOf(Date);
      expect(
        (mockPrisma.refreshToken.updateMany as jest.Mock).mock.invocationCallOrder[0],
      ).toBeLessThan((mockPrisma.refreshToken.create as jest.Mock).mock.invocationCallOrder[0]);
      expect(result.accessToken).toBeDefined();
      expect(result.user).not.toHaveProperty('passwordHash');
    });

    it('does not touch the password or sessions of an already verified user', async () => {
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        purpose: 'login',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });
      mockPrisma.user.findUnique.mockResolvedValue({ ...attackerRow, phoneVerified: true });

      await service.verifyOtp({ phone, code: '123456', purpose: 'login' } as never);

      expect(mockPrisma.user.update).not.toHaveBeenCalled();
      expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('password login is rejected for a user whose phone is not verified', async () => {
      const passwordHash = await bcrypt.hash('Passw0rd!', 4);
      mockPrisma.user.findFirst = jest
        .fn()
        .mockResolvedValue({ ...attackerRow, passwordHash });

      await expect(
        service.login({ emailOrPhone: phone, password: 'Passw0rd!' } as never),
      ).rejects.toThrow('Invalid email/phone or password');
      expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('password login works once the phone is verified', async () => {
      const passwordHash = await bcrypt.hash('Passw0rd!', 4);
      mockPrisma.user.findFirst = jest
        .fn()
        .mockResolvedValue({ ...attackerRow, passwordHash, phoneVerified: true });

      const result = await service.login({
        emailOrPhone: phone,
        password: 'Passw0rd!',
      } as never);
      expect(result.accessToken).toBeDefined();
    });

    it('register without a valid OTP never creates a user', async () => {
      mockPrisma.user.findFirst = jest.fn().mockResolvedValue(null);
      mockPrisma.oTP.findUnique.mockResolvedValue(null);

      await expect(
        service.register({
          email: 'a@example.com',
          phone,
          otpCode: '123456',
          password: 'Passw0rd!',
          role: 'CUSTOMER',
        } as never),
      ).rejects.toThrow(/Verify your phone number/);
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('register with a wrong OTP is rejected and the account is not created', async () => {
      mockPrisma.user.findFirst = jest.fn().mockResolvedValue(null);
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        purpose: 'register',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });

      await expect(
        service.register({
          email: 'a@example.com',
          phone,
          otpCode: '000000',
          password: 'Passw0rd!',
          role: 'CUSTOMER',
        } as never),
      ).rejects.toThrow('Invalid OTP code');
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it("register is refused when the OTP was issued for a different purpose (e.g. login)", async () => {
      mockPrisma.user.findFirst = jest.fn().mockResolvedValue(null);
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        purpose: 'login',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });

      await expect(
        service.register({
          email: 'a@example.com',
          phone,
          otpCode: '123456',
          password: 'Passw0rd!',
          role: 'CUSTOMER',
        } as never),
      ).rejects.toThrow(/Verify your phone number/);
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('register with the correct OTP creates a phone-verified user', async () => {
      mockPrisma.user.findFirst = jest.fn().mockResolvedValue(null);
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        purpose: 'register',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });
      mockPrisma.user.create.mockResolvedValue({
        id: 'new-user',
        email: 'a@example.com',
        phone,
        role: 'CUSTOMER',
        phoneVerified: true,
        customerProfile: { id: 'cp-new' },
        providerProfile: null,
      });

      await service.register({
        email: 'a@example.com',
        phone,
        otpCode: '123456',
        password: 'Passw0rd!',
        role: 'CUSTOMER',
      } as never);

      expect(mockPrisma.user.create.mock.calls[0][0].data).toMatchObject({
        phone,
        phoneVerified: true,
      });
      // The OTP is single-use: it is claimed as verified.
      expect(mockPrisma.oTP.updateMany).toHaveBeenCalledWith({
        where: { phone, verifiedAt: null },
        data: { verifiedAt: expect.any(Date) },
      });
      // A code asked for while the account was being made must not open it: cleared after the insert.
      expect(mockPrisma.oTP.deleteMany).toHaveBeenCalledWith({ where: { phone } });
      expect(mockPrisma.oTP.deleteMany.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
        mockPrisma.user.create.mock.invocationCallOrder[0],
      );
    });
  });

  describe('H5 – OTP send abuse limits', () => {
    const phone = '+919876500777';
    const send = () => service.sendOtp({ phone, purpose: 'login' } as never);
    /** otpSend.count is called as [recent(30s), today for this requester(24h), thisHour, today for the number] per send. */
    const counts = (recent: number, today: number, hour: number, phoneToday = today) =>
      mockPrisma.otpSend.count
        .mockResolvedValueOnce(recent)
        .mockResolvedValueOnce(today)
        .mockResolvedValueOnce(hour)
        .mockResolvedValueOnce(phoneToday);
    const requester = otpRequester(undefined);

    it('allows a send, logs it, and serializes concurrent sends per phone', async () => {
      counts(0, 0, 0);
      await send();
      expect(mockPrisma.$executeRaw).toHaveBeenCalled(); // advisory lock
      expect(mockPrisma.otpSend.create).toHaveBeenCalledWith({ data: { phone, knownUser: false, requester } });
      expect(mockPrisma.oTP.upsert).toHaveBeenCalledTimes(1);
    });

    it('rejects a second send within 30 seconds with 429 and sends nothing', async () => {
      const sendSpy = jest.spyOn(
        (service as unknown as { smsGateway: { sendOtp: unknown } }).smsGateway,
        'sendOtp',
      );
      counts(1, 1, 1);
      await expect(send()).rejects.toMatchObject({ status: 429 });
      expect(sendSpy).not.toHaveBeenCalled();
      expect(mockPrisma.oTP.upsert).not.toHaveBeenCalled();
      expect(mockPrisma.otpSend.create).not.toHaveBeenCalled();
    });

    it('rejects the 6th send in 24 hours with 429', async () => {
      counts(0, 5, 10);
      await expect(send()).rejects.toMatchObject({ status: 429 });
      expect(mockPrisma.oTP.upsert).not.toHaveBeenCalled();
    });

    it('allows exactly 5 sends in 24 hours', async () => {
      counts(0, 4, 10);
      await expect(send()).resolves.toMatchObject({ status: 'sent' });
    });

    it('#27: a stranger who used 5 codes on this number does not block the owner (counted per requester)', async () => {
      // This requester has none today; the number has 5 from someone else.
      counts(0, 0, 10, 5);
      await expect(
        service.sendOtp({ phone, purpose: 'login' } as never, '198.51.100.7'),
      ).resolves.toMatchObject({ status: 'sent' });
      const todayWhere = mockPrisma.otpSend.count.mock.calls[1][0].where;
      expect(todayWhere).toMatchObject({ phone, requester: otpRequester('198.51.100.7') });
    });

    it('lifecycle #11: a registered number gets 40 a day across requesters (strangers need 8+ networks to block it)', async () => {
      mockPrisma.user.findFirst.mockResolvedValue({ id: 'u-1' });
      counts(0, 0, 10, 39);
      await expect(send()).resolves.toMatchObject({ status: 'sent' });
      counts(0, 0, 10, 40);
      await expect(send()).rejects.toMatchObject({ status: 429 });
    });

    it('#27: a number still gets at most 15 codes a day across all requesters', async () => {
      counts(0, 0, 10, 15);
      await expect(send()).rejects.toMatchObject({ status: 429 });
      expect(mockPrisma.oTP.upsert).not.toHaveBeenCalled();
    });

    it('enforces the global hourly cap with 503 and logs an error', async () => {
      const errorSpy = jest
        .spyOn((service as unknown as { logger: { error: unknown } }).logger, 'error')
        .mockImplementation(() => undefined);
      counts(0, 0, env.OTP_GLOBAL_HOURLY_CAP);
      await expect(send()).rejects.toMatchObject({ status: 503 });
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('global hourly cap'));
      expect(mockPrisma.oTP.upsert).not.toHaveBeenCalled();
    });

    it('H8: counts registered and new numbers in separate hourly caps', async () => {
      counts(0, 0, 0);
      await send();
      const hourWhere = mockPrisma.otpSend.count.mock.calls[2][0].where;
      expect(hourWhere).toMatchObject({ knownUser: false });

      // A registered number is checked against its own allowance, logged as knownUser.
      jest.clearAllMocks();
      mockPrisma.user.findFirst.mockResolvedValue({ id: 'u-1' });
      counts(0, 0, 0);
      await send();
      expect(mockPrisma.otpSend.count.mock.calls[2][0].where).toMatchObject({ knownUser: true });
      expect(mockPrisma.otpSend.create).toHaveBeenCalledWith({ data: { phone, knownUser: true, requester } });
    });

    it('a resend after the cooldown replaces the previous OTP (no "wait for it to expire" rule)', async () => {
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: 'old-hash',
        expiresAt: new Date(Date.now() + 9 * 60_000), // still valid
        verifiedAt: null,
      });
      counts(0, 1, 1);
      await expect(send()).resolves.toMatchObject({ status: 'sent' });
      expect(mockPrisma.oTP.upsert).toHaveBeenCalledTimes(1);
      expect(mockPrisma.oTP.upsert.mock.calls[0][0].update.attempts).toBe(0);
    });

    it('sends the SMS BEFORE persisting the OTP', async () => {
      const sendSpy = jest.spyOn(
        (service as unknown as { smsGateway: { sendOtp: unknown } }).smsGateway,
        'sendOtp',
      );
      counts(0, 0, 0);
      await send();
      expect(sendSpy.mock.invocationCallOrder[0]).toBeLessThan(
        mockPrisma.oTP.upsert.mock.invocationCallOrder[0],
      );
    });

    it('a gateway failure returns 503 and never persists an OTP', async () => {
      const errorSpy = jest
        .spyOn((service as unknown as { logger: { error: unknown } }).logger, 'error')
        .mockImplementation(() => undefined);
      jest
        .spyOn((service as unknown as { smsGateway: { sendOtp: unknown } }).smsGateway, 'sendOtp')
        .mockRejectedValue(new Error('MSG91 returned HTTP 500'));
      counts(0, 0, 0);

      await expect(send()).rejects.toMatchObject({ status: 503 });
      expect(mockPrisma.oTP.upsert).not.toHaveBeenCalled();
      // The error is logged with a masked phone and never contains a code.
      expect(String(errorSpy.mock.calls[0][0])).not.toContain(phone);
    });

    describe('with Redis available', () => {
      const makeRedis = (result: number) => ({
        status: 'ready',
        eval: jest.fn().mockResolvedValue(result),
      });
      const withRedis = (result: number) => {
        const redis = makeRedis(result);
        const svc = new AuthService(mockPrisma, mockJwt, redis as never);
        return { svc, redis };
      };

      it('uses Redis (not the database) and passes the three limits', async () => {
        const { svc, redis } = withRedis(0);
        await svc.sendOtp({ phone, purpose: 'login' } as never);
        expect(redis.eval).toHaveBeenCalledTimes(1);
        const args = redis.eval.mock.calls[0];
        expect(args[1]).toBe(4); // four keys
        expect(args.slice(2, 6)).toEqual([
          `weyro:otp:send:cooldown:${phone}`,
          `weyro:otp:send:daily:${phone}:${otpRequester(undefined)}`,
          expect.stringMatching(/^weyro:otp:send:global:new:\d+$/),
          `weyro:otp:send:phone:${phone}`,
        ]);
        expect(args.slice(6)).toEqual(['30', '86400', '5', '3660', String(env.OTP_GLOBAL_HOURLY_CAP), '15']);
        expect(mockPrisma.otpSend.count).not.toHaveBeenCalled();
      });

      it.each([
        [1, 429],
        [2, 429],
        [3, 503],
      ])('maps limiter verdict %i to HTTP %i', async (verdict, status) => {
        const { svc } = withRedis(verdict);
        jest
          .spyOn((svc as unknown as { logger: { error: unknown } }).logger, 'error')
          .mockImplementation(() => undefined);
        await expect(svc.sendOtp({ phone, purpose: 'login' } as never)).rejects.toMatchObject({ status });
        expect(mockPrisma.oTP.upsert).not.toHaveBeenCalled();
      });

      it('mirrors an allowed send into otp_sends, and a failed mirror does not block the SMS', async () => {
        const { svc } = withRedis(0);
        await svc.sendOtp({ phone, purpose: 'login' } as never);
        expect(mockPrisma.otpSend.create).toHaveBeenCalledWith({ data: { phone, knownUser: false, requester: otpRequester(undefined) } });

        mockPrisma.otpSend.create.mockRejectedValueOnce(new Error('db down'));
        const { svc: svc2 } = withRedis(0);
        jest
          .spyOn((svc2 as unknown as { logger: { error: unknown } }).logger, 'error')
          .mockImplementation(() => undefined);
        await expect(svc2.sendOtp({ phone, purpose: 'login' } as never)).resolves.toMatchObject({ status: 'sent' });
      });

      it('restores a fresh daily counter from otp_sends and refuses when the cap is already used', async () => {
        const redis = {
          status: 'ready',
          eval: jest.fn().mockResolvedValue(4),
          set: jest.fn(),
          decr: jest.fn(),
          del: jest.fn(),
        };
        const svc = new AuthService(mockPrisma, mockJwt, redis as never);
        // [this requester today, the number today]
        mockPrisma.otpSend.count.mockResolvedValueOnce(5).mockResolvedValueOnce(7);
        await expect(svc.sendOtp({ phone, purpose: 'login' } as never)).rejects.toMatchObject({ status: 429 });
        expect(redis.set).toHaveBeenCalledWith(`weyro:otp:send:daily:${phone}:${otpRequester(undefined)}`, '6', 'EX', 86400);
        expect(redis.set).toHaveBeenCalledWith(`weyro:otp:send:phone:${phone}`, '8', 'EX', 86400);
        expect(redis.decr).toHaveBeenCalledWith(expect.stringMatching(/^weyro:otp:send:global:new:\d+$/));
        expect(redis.del).toHaveBeenCalledWith(`weyro:otp:send:cooldown:${phone}`);
        expect(mockPrisma.otpSend.create).not.toHaveBeenCalled();
        expect(mockPrisma.oTP.upsert).not.toHaveBeenCalled();
      });

      it('prunes otp_sends rows older than 48 h in Redis mode too', async () => {
        const nodeCrypto = jest.requireActual<typeof import('crypto')>('crypto');
        const realRandomInt = nodeCrypto.randomInt;
        const spy = jest
          .spyOn(nodeCrypto, 'randomInt')
          .mockImplementation(((min: number, max: number) =>
            min === 0 && max === 50 ? 0 : realRandomInt(min, max)) as never);
        try {
          const { svc } = withRedis(0);
          await svc.sendOtp({ phone, purpose: 'login' } as never);
          expect(mockPrisma.otpSend.deleteMany).toHaveBeenCalledWith({
            where: { createdAt: { lt: expect.any(Date) } },
          });
        } finally {
          spy.mockRestore();
        }
      });

      it('falls back to database counts when Redis errors', async () => {
        const redis = { status: 'ready', eval: jest.fn().mockRejectedValue(new Error('ECONNRESET')) };
        const svc = new AuthService(mockPrisma, mockJwt, redis as never);
        jest
          .spyOn((svc as unknown as { logger: { warn: unknown } }).logger, 'warn')
          .mockImplementation(() => undefined);
        counts(0, 0, 0);
        await expect(svc.sendOtp({ phone, purpose: 'login' } as never)).resolves.toMatchObject({ status: 'sent' });
        expect(mockPrisma.otpSend.create).toHaveBeenCalled();
      });
    });
  });

  describe('Phase 4 – optional email and non-enumerating reset', () => {
    const phone = '+919876500888';
    const validOtp = (purpose: string) => ({
      phone,
      code: validHash(phone, '123456'),
      purpose,
      attempts: 0,
      maxAttempts: 5,
      expiresAt: new Date(Date.now() + 60_000),
      verifiedAt: null,
    });

    it('an OTP-created user gets NO placeholder email and can still sign in', async () => {
      mockPrisma.oTP.findUnique.mockResolvedValue(validOtp('login'));
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockImplementation(async ({ data }: any) => ({
        id: 'u-new',
        role: 'CUSTOMER',
        phone,
        email: data.email ?? null,
        phoneVerified: true,
        customerProfile: { id: 'cp-new' },
        providerProfile: null,
      }));

      const result: any = await service.verifyOtp({ phone, code: '123456', purpose: 'login' } as never);

      const data = mockPrisma.user.create.mock.calls[0][0].data;
      expect(data).not.toHaveProperty('email');
      expect(JSON.stringify(data)).not.toContain('@weyro.in');
      expect(result.isNewUser).toBe(true);
      expect(result.user.email).toBeNull();
      // The access token is minted without an email claim.
      const claims = mockJwt.signAsync.mock.calls[0][0];
      expect(claims.sub).toBe('u-new');
      expect(claims.email).toBeUndefined();
    });

    it('reset-password: a missing account and a wrong code give the SAME error', async () => {
      const attempt = async (userRow: unknown, code: string) => {
        mockPrisma.oTP.findUnique.mockResolvedValue(validOtp('reset_password'));
        mockPrisma.user.findUnique.mockResolvedValue(userRow);
        try {
          await service.resetPassword({ phone, code, newPassword: 'NewPassw0rd!' } as never);
          return 'no error';
        } catch (error: any) {
          return { status: error.status, message: error.message };
        }
      };

      const noAccount = await attempt(null, '123456'); // right code, no such account
      const wrongCode = await attempt({ id: 'u1', phone }, '000000'); // account exists, wrong code

      expect(noAccount).toEqual({ status: 400, message: 'Invalid OTP code' });
      expect(wrongCode).toEqual(noAccount);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('OTP abuse: per-IP cap, alerts, password reset', () => {
    const counts = (recent: number, today: number, hour: number) =>
      mockPrisma.otpSend.count
        .mockResolvedValueOnce(recent)
        .mockResolvedValueOnce(today)
        .mockResolvedValueOnce(hour);
    const errors = () =>
      jest
        .spyOn((service as unknown as { logger: { error: unknown } }).logger, 'error')
        .mockImplementation(() => undefined);

    it(`one IP gets ${env.OTP_IP_HOURLY_CAP} codes an hour across different numbers; the next is refused (429)`, async () => {
      expect(env.OTP_IP_HOURLY_CAP).toBe(5);
      const sms = jest.spyOn((service as unknown as { smsGateway: { sendOtp: () => unknown } }).smsGateway, 'sendOtp');
      for (let i = 0; i < 5; i++) {
        counts(0, 0, i);
        await expect(service.sendOtp({ phone: `+91987650010${i}`, purpose: 'login' } as never, '203.0.113.9')).resolves.toMatchObject({ status: 'sent' });
      }
      await expect(service.sendOtp({ phone: '+919876500109', purpose: 'login' } as never, '203.0.113.9')).rejects.toMatchObject({ status: 429 });
      expect(sms).toHaveBeenCalledTimes(5);
      // Another network is unaffected.
      counts(0, 0, 5);
      await expect(service.sendOtp({ phone: '+919876500110', purpose: 'login' } as never, '198.51.100.4')).resolves.toMatchObject({ status: 'sent' });
    });

    it('at the global cap: every send gets 503, the alert is logged once', async () => {
      const errorSpy = errors();
      for (let i = 0; i < 3; i++) {
        counts(0, 0, env.OTP_GLOBAL_HOURLY_CAP);
        await expect(service.sendOtp({ phone: `+91987650020${i}`, purpose: 'login' } as never)).rejects.toMatchObject({ status: 503 });
      }
      const alerts = errorSpy.mock.calls.filter(([m]) => String(m).includes('OTP_ABUSE_ALERT'));
      expect(alerts).toHaveLength(1);
      expect(String(alerts[0][0])).toContain('global hourly cap');
    });

    it('warns once when sends pass 80% of the global cap', async () => {
      const errorSpy = errors();
      const at80 = Math.ceil(env.OTP_GLOBAL_HOURLY_CAP * 0.8);
      counts(0, 0, at80 - 2); // this send is number at80 - 1: no warning yet
      await service.sendOtp({ phone: '+919876500301', purpose: 'login' } as never);
      expect(errorSpy).not.toHaveBeenCalled();
      counts(0, 0, at80 - 1);
      await service.sendOtp({ phone: '+919876500302', purpose: 'login' } as never);
      counts(0, 0, at80 + 5);
      await service.sendOtp({ phone: '+919876500303', purpose: 'login' } as never);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0][0])).toMatch(/OTP_ABUSE_ALERT.*80%/);
    });

    const resetOtp = (phone: string) =>
      mockPrisma.oTP.findUnique.mockResolvedValue({
        phone,
        code: validHash(phone, '123456'),
        purpose: 'reset_password',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60_000),
        verifiedAt: null,
      });

    it.each([
      ['disabled', { isActive: false, deletedAt: null }],
      ['deleted', { isActive: true, deletedAt: new Date() }],
    ])('reset-password refuses a %s account (nothing written), with the wrong-code message', async (_name, state) => {
      const phone = '+919000000021';
      resetOtp(phone);
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u21', role: 'CUSTOMER', phone, ...state });
      await expect(
        service.resetPassword({ phone, code: '123456', newPassword: 'NewPass123!' } as never),
      ).rejects.toThrow('Invalid OTP code');
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('reset-password shares the per-phone attempt window with verify-otp', async () => {
      const phone = '+919000000022';
      resetOtp(phone);
      mockPrisma.user.findUnique.mockResolvedValue(null);
      for (let i = 0; i < 10; i++) {
        await expect(
          service.resetPassword({ phone, code: '000000', newPassword: 'NewPass123!' } as never),
        ).rejects.toThrow('Invalid OTP code');
      }
      await expect(
        service.resetPassword({ phone, code: '000000', newPassword: 'NewPass123!' } as never),
      ).rejects.toThrow(/Too many verification attempts/);
    });
  });

  describe('failed logins: lock, logs, admin sign-in', () => {
    const warnings = () =>
      jest.spyOn((service as unknown as { logger: { warn: unknown } }).logger, 'warn').mockImplementation(() => undefined);
    const login = (emailOrPhone: string, password: string, totpCode?: string) =>
      service.login({ emailOrPhone, password, ...(totpCode ? { totpCode } : {}) } as never, '203.0.113.7');

    it('locks an account after 10 wrong passwords, even the right one, for 15 minutes (429)', async () => {
      const passwordHash = await bcrypt.hash('Right123!', 4);
      mockPrisma.user.findFirst = jest.fn().mockResolvedValue({
        id: 'u-lock', role: 'CUSTOMER', email: 'priya@example.com', passwordHash, isActive: true, phoneVerified: true,
      });
      const warn = warnings();
      for (let i = 0; i < 10; i++) {
        await expect(login('priya@example.com', 'Wrong123!')).rejects.toMatchObject({ status: 401 });
      }
      await expect(login('Priya@Example.com', 'Right123!')).rejects.toMatchObject({ status: 429 });
      const logged = warn.mock.calls.map(([m]) => String(m));
      expect(logged.filter((m) => m.startsWith('LOGIN_FAILED'))).toHaveLength(10);
      expect(logged[9]).toContain('p***@example.com');
      expect(logged[9]).toContain('203.0.113.7');
      expect(logged.join(' ')).not.toContain('priya@');
      expect(logged.join(' ')).not.toContain('Wrong123');
    });

    it('locks an unknown email the same way, so the lock reveals nothing', async () => {
      mockPrisma.user.findFirst = jest.fn().mockResolvedValue(null);
      warnings();
      for (let i = 0; i < 10; i++) {
        await expect(login('nobody@example.com', 'Guess123!')).rejects.toMatchObject({ status: 401 });
      }
      await expect(login('nobody@example.com', 'Guess123!')).rejects.toMatchObject({ status: 429 });
    });

    it('a successful login clears the count; admin sign-ins are logged', async () => {
      const SECRET = base32Encode(Buffer.from('12345678901234567890'));
      const passwordHash = await bcrypt.hash('Right123!', 4);
      mockPrisma.user.update = jest.fn();
      mockPrisma.user.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      mockPrisma.user.findFirst = jest.fn().mockResolvedValue({
        id: 'u-admin', role: 'ADMIN', email: 'boss@example.com', passwordHash, isActive: true, phoneVerified: true,
        totpSecret: SECRET, totpEnabledAt: new Date(), totpLastStep: null,
      });
      const code = () => totpAt(SECRET, Math.floor(Date.now() / 30_000));
      const warn = warnings();
      // H1: the right password without the authenticator code is not enough.
      await expect(login('boss@example.com', 'Right123!')).rejects.toMatchObject({ status: 401 });
      for (let i = 0; i < 8; i++) await expect(login('boss@example.com', 'Nope123!')).rejects.toMatchObject({ status: 401 });
      await expect(login('boss@example.com', 'Right123!', code())).resolves.toHaveProperty('accessToken');
      // Count reset: nine more mistakes still don't lock.
      for (let i = 0; i < 9; i++) await expect(login('boss@example.com', 'Nope123!')).rejects.toMatchObject({ status: 401 });
      await expect(login('boss@example.com', 'Right123!', code())).resolves.toHaveProperty('accessToken');
      expect(warn.mock.calls.filter(([m]) => String(m).startsWith('ADMIN_LOGIN'))).toHaveLength(2);
    });
  });
});
