import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';

/**
 * SEAM: tenant resolution / authentication.
 *
 * Every tenant-scoped route runs behind this guard. It resolves the acting
 * tenant and stashes it on the request for {@link CurrentTenant} to read.
 *
 * ┌─ PRODUCTION ─────────────────────────────────────────────────────────────┐
 * │ Replace the dev fallback below with Recrivio's real auth: validate the    │
 * │ session cookie / JWT, derive the tenantId (company) from the authenticated │
 * │ principal, and reject anything unauthenticated. The rest of the codebase   │
 * │ only ever reads `req.tenantId`, so nothing else changes.                   │
 * └────────────────────────────────────────────────────────────────────────────┘
 *
 * DEV FALLBACK: trusts the `x-tenant-id` header. This is intentionally insecure
 * and MUST NOT ship to production — it lets any caller impersonate any tenant.
 */
@Injectable()
export class TenantAuthGuard implements CanActivate {
  private readonly logger = new Logger(TenantAuthGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { tenantId?: string }>();

    // --- SEAM: replace this block with real session/JWT auth. -----------------
    const tenantId = req.header('x-tenant-id')?.trim();
    if (!tenantId) {
      throw new UnauthorizedException(
        'Missing tenant context. In dev, send an "x-tenant-id" header. ' +
          '(Production: this is where real auth resolves the tenant.)',
      );
    }
    // --------------------------------------------------------------------------

    req.tenantId = tenantId;
    return true;
  }
}
