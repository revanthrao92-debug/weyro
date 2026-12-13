import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuthUserPayload } from '../../../common/types/auth-user-payload.type';

@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user: AuthUserPayload = request.user;

    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }

    if (user.role !== 'ADMIN') {
      throw new ForbiddenException('Access restricted to administrators');
    }

    // The token's role claim lives 15 min: re-read it, so a demoted or deactivated admin loses the
    // admin plane at once. Admin traffic is small; one primary-key read per request.
    const current = await this.prisma.user.findUnique({
      where: { id: user.sub },
      select: { role: true, isActive: true, deletedAt: true },
    });
    if (current?.role !== 'ADMIN' || !current.isActive || current.deletedAt) {
      throw new ForbiddenException('Access restricted to administrators');
    }

    return true;
  }
}
