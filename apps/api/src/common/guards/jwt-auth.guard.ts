import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { env } from '../../config/env.config';
import { AuthUserPayload } from '../types/auth-user-payload.type';
import { SessionRevocationService } from '../auth/session-revocation.service';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
    // Optional so the guard can still be built standalone (unit tests).
    @Optional() private readonly revocation?: SessionRevocationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest<Request>();
    const token = this.extractTokenFromHeader(request);

    if (isPublic) {
      // Public pages work signed out. A valid sign-in (same checks as below) is noticed as
      // `request.viewer` — NOT request.user, which would make the throttler count public auth
      // routes per account instead of per IP — so the parts catalogue can show a demo account the
      // demo world (audit #21). A bad, revoked or missing token just means "signed out".
      if (token) {
        try {
          (request as any).viewer = await this.verifiedPayload(token);
        } catch {
          // ignored on purpose: public route
        }
      }
      return true;
    }

    if (!token) {
      throw new UnauthorizedException('Authentication token is required');
    }

    try {
      (request as any).user = await this.verifiedPayload(token);
      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Invalid or expired authentication token');
    }
  }

  /** Signature, required claims, revocation (M10, one login) and the admin re-check (audit #7). */
  private async verifiedPayload(token: string): Promise<AuthUserPayload> {
    const payload = await this.jwtService.verifyAsync<AuthUserPayload>(token, {
      secret: env.JWT_ACCESS_SECRET,
      // Pin the algorithm — never let the token choose it.
      algorithms: ['HS256'],
    });

    // Required claims. A valid signature alone is not enough.
    if (typeof payload?.sub !== 'string' || payload.sub.length === 0) {
      throw new UnauthorizedException('Invalid authentication token claims');
    }
    if (
      !['CUSTOMER', 'PROVIDER', 'BOTH', 'ADMIN'].includes(payload.role as string)
    ) {
      throw new UnauthorizedException('Invalid authentication token claims');
    }

    // M10: a suspended / deactivated user's still-valid access token is refused.
    if (this.revocation && (await this.revocation.isRevoked(payload.sub, (payload as any).iat, payload.fid))) {
      throw new UnauthorizedException('This account has been suspended');
    }
    // Audit #7: every admin path (AdminAuthGuard, @Roles, service role checks) trusts this claim,
    // so it is confirmed against the database here, once. 401 makes the app refresh to its real role.
    if (payload.role === 'ADMIN' && this.revocation && !(await this.revocation.isStillAdmin(payload.sub))) {
      throw new UnauthorizedException('Your admin access has changed. Please sign in again.');
    }
    return payload;
  }

  private extractTokenFromHeader(request: Request): string | undefined {
    const authHeader = request.headers.authorization;
    if (!authHeader) {
      return undefined;
    }
    const [type, token] = authHeader.split(' ');
    return type?.toLowerCase() === 'bearer' ? token : undefined;
  }
}
