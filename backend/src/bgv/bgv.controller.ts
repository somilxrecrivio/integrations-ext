import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentTenant } from '../common/current-tenant.decorator';
import { TenantAuthGuard } from '../common/tenant.guard';
import { BgvService } from './bgv.service';

/** Tenant-scoped list of verifications. Behind the tenant guard. */
@Controller('verifications')
@UseGuards(TenantAuthGuard)
export class BgvController {
  constructor(private readonly bgv: BgvService) {}

  @Get()
  async list(@CurrentTenant() tenantId: string) {
    const rows = await this.bgv.listForTenant(tenantId);
    return rows.map((v) => ({
      id: v.id,
      externalId: v.externalId,
      status: v.status,
      candidate: v.candidate,
      consentAt: v.consentAt,
      createdAt: v.createdAt,
    }));
  }
}
