import {
  createParamDecorator,
  ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import { Request } from 'express';

/**
 * Injects the tenantId resolved by {@link TenantAuthGuard}. Using this decorator
 * without the guard is a programming error, so we fail loudly rather than return
 * an undefined tenant that could leak across companies.
 */
export const CurrentTenant = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<Request & { tenantId?: string }>();
    if (!req.tenantId) {
      throw new InternalServerErrorException(
        'CurrentTenant used on a route not protected by TenantAuthGuard.',
      );
    }
    return req.tenantId;
  },
);
