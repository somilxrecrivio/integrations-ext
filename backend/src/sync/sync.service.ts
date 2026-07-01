import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { Candidate } from '../bgv/candidate';
import { ConnectionService } from '../greythr/connection.service';
import { GreythrClient } from '../greythr/greythr.client';
import { GreythrEmployee, IntegrationErrorCode } from '../greythr/greythr.types';
import { IntegrationError } from '../greythr/integration.error';
import { PrismaService } from '../prisma/prisma.service';
import { SyncScheduler } from './sync.scheduler';

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly greythr: GreythrClient,
    // forwardRef: GreythrModule <-> SyncModule cycle.
    @Inject(forwardRef(() => ConnectionService))
    private readonly connection: ConnectionService,
    private readonly scheduler: SyncScheduler,
  ) {}

  /**
   * BASELINE: record the entire existing roster into SeenEmployee and mark the
   * connection baselineComplete. Triggers NOTHING — existing staff are not new
   * hires (acceptance criterion 4).
   */
  async runBaseline(tenantId: string): Promise<void> {
    this.logger.log(`sync.baseline.start tenant=${tenantId}`);
    const creds = await this.connection.getDecryptedCreds(tenantId);
    const token = await this.greythr.fetchToken(tenantId, creds);

    let count = 0;
    for await (const emp of this.greythr.listEmployees(tenantId, creds, token)) {
      const externalId = this.externalId(emp);
      if (!externalId) continue;
      await this.upsertSeen(tenantId, externalId);
      count += 1;
    }

    await this.connection.markBaselineComplete(tenantId);
    await this.connection.touchLastSync(tenantId);
    this.logger.log(`sync.baseline.done tenant=${tenantId} recorded=${count}`);
  }

  /**
   * POLL: detect new hires via set difference against SeenEmployee, and enqueue a
   * trigger for each. Runs only after baseline. Sustained auth failure flips the
   * connection to BROKEN and stops polling.
   */
  async runPoll(tenantId: string): Promise<void> {
    const conn = await this.connection.find(tenantId);
    if (!conn) {
      this.logger.warn(`sync.poll.skip tenant=${tenantId} reason=no_connection`);
      return;
    }
    if (conn.status !== 'CONNECTED') {
      this.logger.warn(`sync.poll.skip tenant=${tenantId} reason=status_${conn.status}`);
      return;
    }
    if (!conn.baselineComplete) {
      // Baseline hasn't finished yet — do not diff, or we'd trigger the roster.
      this.logger.log(`sync.poll.skip tenant=${tenantId} reason=baseline_pending`);
      return;
    }

    const creds = await this.connection.getDecryptedCreds(tenantId);

    try {
      const token = await this.greythr.fetchToken(tenantId, creds);

      // Load the tenant's seen set once for an in-memory diff.
      const seenRows = await this.prisma.seenEmployee.findMany({
        where: { tenantId },
        select: { externalId: true },
      });
      const seen = new Set(seenRows.map((r) => r.externalId));

      let newCount = 0;
      for await (const emp of this.greythr.listEmployees(tenantId, creds, token)) {
        const externalId = this.externalId(emp);
        if (!externalId || seen.has(externalId)) continue;

        // New hire. Enqueue a trigger (jobId-idempotent) then record as seen so a
        // subsequent poll won't re-enqueue even before the trigger job runs.
        const candidate = this.mapCandidate(emp, externalId);
        await this.scheduler.enqueueTrigger(tenantId, { tenantId, candidate });
        await this.upsertSeen(tenantId, externalId);
        seen.add(externalId);
        newCount += 1;
      }

      await this.connection.touchLastSync(tenantId);
      this.logger.log(`sync.poll.done tenant=${tenantId} newHires=${newCount}`);
    } catch (err) {
      if (
        err instanceof IntegrationError &&
        err.code === IntegrationErrorCode.GREYTHR_AUTH_FAILED
      ) {
        // Credentials revoked/rotated in greytHR: stop polling, surface reconnect.
        this.logger.error(`sync.poll.auth_failed tenant=${tenantId} -> BROKEN`);
        await this.connection.markBroken(tenantId);
        return; // handled — do not rethrow (would retry a broken connection)
      }
      // 429/5xx/network: rethrow so BullMQ retries with backoff.
      this.logger.warn(
        `sync.poll.error tenant=${tenantId}: ${(err as Error).message} (will retry)`,
      );
      throw err;
    }
  }

  private async upsertSeen(tenantId: string, externalId: string): Promise<void> {
    await this.prisma.seenEmployee.upsert({
      where: { tenantId_externalId: { tenantId, externalId } },
      create: { tenantId, externalId },
      update: {}, // already seen — nothing to change
    });
  }

  private externalId(emp: GreythrEmployee): string | null {
    const id = emp.employeeId ?? emp.employeeNo;
    return id === undefined || id === null ? null : String(id);
  }

  /**
   * Map a greytHR employee to our Candidate shape.
   *
   * SINGLE SOURCE OF TRUTH for the mapping — kept minimal on purpose. The field
   * names below need confirming against the real Employee API payload (see
   * greythr.types.ts "// confirm"). Do not add fields we're unsure of.
   */
  private mapCandidate(emp: GreythrEmployee, externalId: string): Candidate {
    const name =
      [emp.firstName, emp.lastName].filter(Boolean).join(' ').trim() ||
      String(emp.employeeNo ?? externalId);
    return {
      externalId,
      name,
      email: emp.email ?? emp.personalEmail, // confirm which field the BGV needs
      employeeNo: emp.employeeNo ? String(emp.employeeNo) : undefined,
      dateOfJoining: emp.dateOfJoining, // confirm field name/format
    };
  }
}
