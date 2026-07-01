import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { Prisma, Verification, VerificationStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { Candidate } from './candidate';

// Consent link validity. Single-use is enforced by clearing the token on consent.
const CONSENT_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

@Injectable()
export class BgvService {
  private readonly logger = new Logger(BgvService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Idempotently create a PENDING_CONSENT verification for a new hire.
   *
   * Idempotency (layer 2 — the DB): the unique (tenantId, externalId) constraint
   * means a duplicate trigger is caught and no-ops. (Layer 1 is the BullMQ jobId
   * `greythr:{tenantId}:{externalId}` on the trigger job — see sync.service.)
   */
  async trigger(tenantId: string, candidate: Candidate): Promise<void> {
    const consentToken = this.generateToken();
    try {
      await this.prisma.verification.create({
        data: {
          tenantId,
          externalId: candidate.externalId,
          status: VerificationStatus.PENDING_CONSENT,
          candidate: candidate as unknown as Prisma.InputJsonValue,
          consentToken,
        },
      });
    } catch (err) {
      if (this.isUniqueViolation(err)) {
        // Already triggered for this employee — expected on re-poll. No-op.
        this.logger.log(
          `bgv.trigger.duplicate tenant=${tenantId} externalId=${candidate.externalId} (no-op)`,
        );
        return;
      }
      throw err;
    }

    // SEAM: real transactional email. For now we log the hosted consent link so a
    // demo can copy it. In production this is emailed to candidate.email.
    const link = `${this.baseUrl()}/consent/${consentToken}`;
    this.logger.log(
      `bgv.trigger.created tenant=${tenantId} externalId=${candidate.externalId} ` +
        `consentLink=${link}`,
    );

    await this.audit.record(tenantId, 'BGV_TRIGGERED', {
      externalId: candidate.externalId,
    });
  }

  /** Load a verification by consent token (public consent page). */
  async findByConsentToken(token: string): Promise<Verification | null> {
    return this.prisma.verification.findUnique({ where: { consentToken: token } });
  }

  /**
   * Record consent and advance PENDING_CONSENT -> READY, then hand off to the
   * real BGV pipeline (seam). Single-use: the token is cleared so the link can't
   * be replayed. Returns the outcome so the controller can render the right page.
   */
  async confirmConsent(
    token: string,
  ): Promise<'ok' | 'not_found' | 'already_used' | 'expired'> {
    const v = await this.prisma.verification.findUnique({
      where: { consentToken: token },
    });
    if (!v) {
      // Either invalid, or already consented (token cleared). Distinguish by
      // looking for a recently-consented verification is not possible by token
      // (it's null), so treat an unknown token as not_found/already_used.
      return 'not_found';
    }
    if (v.status !== VerificationStatus.PENDING_CONSENT) {
      return 'already_used';
    }
    if (Date.now() - v.createdAt.getTime() > CONSENT_TOKEN_TTL_MS) {
      return 'expired';
    }

    // Atomic single-use: only flip if still PENDING_CONSENT with this token.
    const updated = await this.prisma.verification.updateMany({
      where: {
        id: v.id,
        status: VerificationStatus.PENDING_CONSENT,
        consentToken: token,
      },
      data: {
        status: VerificationStatus.READY,
        consentAt: new Date(),
        consentToken: null, // single-use: burn the token
      },
    });
    if (updated.count === 0) {
      // Lost a race with a concurrent consent POST.
      return 'already_used';
    }

    await this.audit.record(v.tenantId, 'CONSENT_GIVEN', { externalId: v.externalId });
    this.logger.log(
      `bgv.consent.given tenant=${v.tenantId} externalId=${v.externalId} -> READY`,
    );

    // SEAM: enqueue to the real BGV pipeline (the actual background checks).
    // TODO: enqueue to real BGV pipeline — hand off { tenantId, externalId,
    // candidate } to the existing checking pipeline. Left as a documented seam.
    this.handOffToBgvPipeline(v);

    return 'ok';
  }

  /** List verifications for a tenant (tenant-scoped). Masks nothing — no secrets here. */
  async listForTenant(tenantId: string): Promise<Verification[]> {
    return this.prisma.verification.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  // --- SEAM ------------------------------------------------------------------
  /** SEAM: real BGV pipeline hand-off. Currently a logged no-op. */
  private handOffToBgvPipeline(v: Verification): void {
    // TODO: enqueue to real BGV pipeline.
    this.logger.log(
      `bgv.pipeline.handoff (SEAM) tenant=${v.tenantId} externalId=${v.externalId}`,
    );
  }
  // ---------------------------------------------------------------------------

  private generateToken(): string {
    return randomBytes(32).toString('base64url');
  }

  private baseUrl(): string {
    return this.config.get<string>('APP_BASE_URL')!.replace(/\/+$/, '');
  }

  private isUniqueViolation(err: unknown): boolean {
    return (
      err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
    );
  }
}
