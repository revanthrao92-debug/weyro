import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { AuthUserPayload } from '../types/auth-user-payload.type';

/**
 * The signed-in caller on any route: `request.user` on protected routes, `request.viewer` (a valid
 * token noticed by JwtAuthGuard) on @Public() ones; undefined when signed out. Only for choosing
 * what to show (e.g. the demo world, audit #21), never for permission or rate limits.
 */
export const Viewer = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUserPayload | undefined => {
  const request = ctx.switchToHttp().getRequest();
  return request.user ?? request.viewer;
});
