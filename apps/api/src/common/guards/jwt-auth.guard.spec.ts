import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from './jwt-auth.guard';
import { env } from '../../config/env.config';

function context(authorization?: string) {
  const request: any = { headers: authorization ? { authorization } : {} };
  return {
    request,
    ctx: {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as any,
  };
}

function guardFor(isPublic = false) {
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(isPublic),
  } as any;
  return new JwtAuthGuard(new JwtService(), reflector);
}

describe('JwtAuthGuard', () => {
  const jwt = new JwtService();
  const payload = {
    sub: 'user-1',
    email: 'user@test.com',
    role: 'CUSTOMER' as const,
  };

  it('accepts a valid token and attaches the payload', async () => {
    const token = await jwt.signAsync(payload, { secret: env.JWT_ACCESS_SECRET });
    const { ctx, request } = context(`Bearer ${token}`);
    await expect(guardFor().canActivate(ctx)).resolves.toBe(true);
    expect(request.user).toMatchObject({ sub: 'user-1', role: 'CUSTOMER' });
  });

  it('rejects a forged token signed with another secret', async () => {
    const token = await jwt.signAsync(payload, {
      secret: 'attacker-secret-that-is-long-enough-32chars',
    });
    const { ctx } = context(`Bearer ${token}`);
    await expect(guardFor().canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects an expired token', async () => {
    const token = await jwt.signAsync(payload, {
      secret: env.JWT_ACCESS_SECRET,
      expiresIn: '-5s',
    });
    const { ctx } = context(`Bearer ${token}`);
    await expect(guardFor().canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a malformed token', async () => {
    const { ctx } = context('Bearer not-a-jwt');
    await expect(guardFor().canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a token without a subject claim', async () => {
    const token = await jwt.signAsync(
      { email: 'x@test.com', role: 'CUSTOMER' },
      { secret: env.JWT_ACCESS_SECRET },
    );
    const { ctx } = context(`Bearer ${token}`);
    await expect(guardFor().canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a token with an unknown role claim', async () => {
    const token = await jwt.signAsync(
      { ...payload, role: 'SUPERUSER' },
      { secret: env.JWT_ACCESS_SECRET },
    );
    const { ctx } = context(`Bearer ${token}`);
    await expect(guardFor().canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('allows @Public routes without a token', async () => {
    const { ctx } = context(undefined);
    await expect(guardFor(true).canActivate(ctx)).resolves.toBe(true);
  });

  describe('public routes (audit #21 review)', () => {
    const publicGuard = (isRevoked: jest.Mock) => {
      const reflector = { getAllAndOverride: jest.fn().mockReturnValue(true) } as any;
      return new JwtAuthGuard(new JwtService(), reflector, { isRevoked } as any);
    };

    it('notices a valid sign-in as request.viewer, never request.user (the throttler keys on user)', async () => {
      const token = await jwt.signAsync(payload, { secret: env.JWT_ACCESS_SECRET });
      const { ctx, request } = context(`Bearer ${token}`);
      await expect(publicGuard(jest.fn().mockResolvedValue(false)).canActivate(ctx)).resolves.toBe(true);
      expect(request.viewer).toMatchObject({ sub: 'user-1' });
      expect(request.user).toBeUndefined();
    });

    it('treats a revoked or broken token as signed out, and still lets the public page through', async () => {
      const token = await jwt.signAsync(payload, { secret: env.JWT_ACCESS_SECRET });
      const revoked = context(`Bearer ${token}`);
      await expect(publicGuard(jest.fn().mockResolvedValue(true)).canActivate(revoked.ctx)).resolves.toBe(true);
      expect(revoked.request.viewer).toBeUndefined();
      const broken = context('Bearer not-a-token');
      await expect(publicGuard(jest.fn()).canActivate(broken.ctx)).resolves.toBe(true);
      expect(broken.request.viewer).toBeUndefined();
    });
  });

  describe('M10 – revoked users', () => {
    const guardWith = (isRevoked: jest.Mock) => {
      const reflector = { getAllAndOverride: jest.fn().mockReturnValue(false) } as any;
      return new JwtAuthGuard(new JwtService(), reflector, { isRevoked } as any);
    };

    it('refuses a perfectly valid token whose user was suspended, passing the token\'s iat', async () => {
      const token = await jwt.signAsync(payload, { secret: env.JWT_ACCESS_SECRET });
      const isRevoked = jest.fn().mockResolvedValue(true);
      const { ctx, request } = context(`Bearer ${token}`);

      await expect(guardWith(isRevoked).canActivate(ctx)).rejects.toThrow('This account has been suspended');
      expect(isRevoked).toHaveBeenCalledWith('user-1', expect.any(Number), undefined);
      expect(request.user).toBeUndefined();
    });

    it('lets a non-revoked user through', async () => {
      const token = await jwt.signAsync(payload, { secret: env.JWT_ACCESS_SECRET });
      const { ctx, request } = context(`Bearer ${token}`);
      await expect(guardWith(jest.fn().mockResolvedValue(false)).canActivate(ctx)).resolves.toBe(true);
      expect(request.user).toMatchObject({ sub: 'user-1' });
    });

    it('does not even consult the revocation list for public routes or bad tokens', async () => {
      const isRevoked = jest.fn();
      const { ctx } = context('Bearer not-a-jwt');
      await expect(guardWith(isRevoked).canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(isRevoked).not.toHaveBeenCalled();
    });
  });
});
