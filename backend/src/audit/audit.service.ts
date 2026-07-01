import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Well-known audit actions (DPDP / audit trail — architecture.md §8). */
export type AuditAction =
  | 'CONNECTION_CREATED'
  | 'CONNECTION_RECONNECTED'
  | 'CONNECTION_DISCONNECTED'
  | 'CONNECTION_BROKEN'
  | 'BASELINE_COMPLETED'
  | 'BGV_TRIGGERED'
  | 'CONSENT_GIVEN';

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Append an audit record. `detail` must never contain secrets — callers pass
   * identifiers only. Best-effort: a logging failure must not break the flow.
   */
  async record(
    tenantId: string,
    action: AuditAction,
    detail?: Prisma.InputJsonValue,
  ): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: { tenantId, action, detail: detail ?? Prisma.JsonNull },
      });
      this.logger.log(`audit action=${action} tenant=${tenantId}`);
    } catch (err) {
      this.logger.error(
        `audit.failed action=${action} tenant=${tenantId}: ${(err as Error).message}`,
      );
    }
  }
}
