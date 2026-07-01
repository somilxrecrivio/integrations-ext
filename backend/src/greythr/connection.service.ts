import {
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConnectionStatus, GreythrConnection } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../crypto/crypto.service';
import { PrismaService } from '../prisma/prisma.service';
import { SyncScheduler } from '../sync/sync.scheduler';
import { ConnectDto } from './dto/connect.dto';
import { GreythrClient } from './greythr.client';
import { GreythrCreds } from './greythr.types';

/** Status view returned to the dashboard — NEVER includes the secret. */
export interface ConnectionStatusView {
  connected: boolean;
  status: ConnectionStatus | null;
  domain: string | null;
  clientId: string | null;
  secretMask: string | null; // e.g. "••••••" — proves a secret exists, reveals nothing
  baselineComplete: boolean;
  lastSyncAt: string | null;
}

@Injectable()
export class ConnectionService {
  private readonly logger = new Logger(ConnectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly greythr: GreythrClient,
    private readonly audit: AuditService,
    // forwardRef: SyncModule <-> GreythrModule are mutually dependent.
    @Inject(forwardRef(() => SyncScheduler))
    private readonly scheduler: SyncScheduler,
  ) {}

  /**
   * Verify supplied keys against greytHR, and only on success encrypt + persist,
   * kick off the baseline, and register the per-tenant poll job.
   *
   * INVARIANT: nothing is persisted on failure, and the secret is never returned.
   * verifyCredentials throws an IntegrationError with a machine-readable code,
   * which the controller maps to a 4xx body.
   */
  async verifyAndSave(
    tenantId: string,
    dto: ConnectDto,
  ): Promise<ConnectionStatusView> {
    const creds: GreythrCreds = {
      domain: dto.domain,
      clientId: dto.clientId,
      clientSecret: dto.clientSecret,
    };

    // 1. PROVE the keys (fetch a token) AND confirm the Employee API role.
    //    Throws IntegrationError on any failure — we persist nothing.
    this.logger.log(`connection.verify.start tenant=${tenantId} domain=${dto.domain}`);
    await this.greythr.verifyCredentials(tenantId, creds);

    // 2. Encrypt ONLY the secret. Domain + clientId stay plaintext (identifiers).
    const clientSecretEnc = this.crypto.encrypt(dto.clientSecret);

    // 3. Upsert the connection as CONNECTED. Reconnect clears a prior BROKEN state.
    const conn = await this.prisma.greythrConnection.upsert({
      where: { tenantId },
      create: {
        tenantId,
        domain: dto.domain,
        clientId: dto.clientId,
        clientSecretEnc,
        status: ConnectionStatus.CONNECTED,
        // A fresh connection must re-baseline; leave baselineComplete=false.
      },
      update: {
        domain: dto.domain,
        clientId: dto.clientId,
        clientSecretEnc,
        status: ConnectionStatus.CONNECTED,
        baselineComplete: false, // re-baseline on (re)connect so we don't false-trigger
      },
    });

    // 4. Enqueue baseline + register the per-tenant repeatable poll job.
    await this.scheduler.enqueueBaseline(tenantId);
    await this.scheduler.registerPoll(tenantId);

    // 5. Audit (no secret in the detail).
    await this.audit.record(tenantId, 'CONNECTION_CREATED', {
      domain: dto.domain,
      clientId: dto.clientId,
    });

    this.logger.log(`connection.verify.saved tenant=${tenantId}`);
    return this.toStatusView(conn);
  }

  /** Re-verify existing-or-new keys and clear a BROKEN state. Same path as connect. */
  async reconnect(tenantId: string, dto: ConnectDto): Promise<ConnectionStatusView> {
    const view = await this.verifyAndSave(tenantId, dto);
    await this.audit.record(tenantId, 'CONNECTION_RECONNECTED', { domain: dto.domain });
    return view;
  }

  /** Decrypt the stored creds for background work (sync). Never leaves the server. */
  async getDecryptedCreds(tenantId: string): Promise<GreythrCreds> {
    const conn = await this.prisma.greythrConnection.findUnique({ where: { tenantId } });
    if (!conn) {
      throw new NotFoundException(`No greytHR connection for tenant ${tenantId}.`);
    }
    return {
      domain: conn.domain,
      clientId: conn.clientId,
      clientSecret: this.crypto.decrypt(conn.clientSecretEnc),
    };
  }

  /** Load the raw connection row (tenant-scoped), or null. */
  async find(tenantId: string): Promise<GreythrConnection | null> {
    return this.prisma.greythrConnection.findUnique({ where: { tenantId } });
  }

  /** Transition status. Used by the poll job (BROKEN) and disconnect (DISABLED). */
  async setStatus(tenantId: string, status: ConnectionStatus): Promise<void> {
    await this.prisma.greythrConnection.update({
      where: { tenantId },
      data: { status },
    });
    this.logger.log(`connection.status tenant=${tenantId} status=${status}`);
  }

  /** Mark a connection BROKEN and stop its polling (auth revoked, sustained failure). */
  async markBroken(tenantId: string): Promise<void> {
    await this.setStatus(tenantId, ConnectionStatus.BROKEN);
    await this.scheduler.removePoll(tenantId);
    await this.audit.record(tenantId, 'CONNECTION_BROKEN');
  }

  /** Disable a connection and stop polling. Row is kept for audit/history. */
  async disconnect(tenantId: string): Promise<void> {
    const conn = await this.prisma.greythrConnection.findUnique({ where: { tenantId } });
    if (!conn) throw new NotFoundException(`No greytHR connection for tenant ${tenantId}.`);
    await this.setStatus(tenantId, ConnectionStatus.DISABLED);
    await this.scheduler.removePoll(tenantId);
    await this.greythr.invalidateToken(tenantId);
    await this.audit.record(tenantId, 'CONNECTION_DISCONNECTED');
    this.logger.log(`connection.disconnected tenant=${tenantId}`);
  }

  /** Update the last successful sync timestamp. */
  async touchLastSync(tenantId: string): Promise<void> {
    await this.prisma.greythrConnection.update({
      where: { tenantId },
      data: { lastSyncAt: new Date() },
    });
  }

  async markBaselineComplete(tenantId: string): Promise<void> {
    await this.prisma.greythrConnection.update({
      where: { tenantId },
      data: { baselineComplete: true },
    });
    await this.audit.record(tenantId, 'BASELINE_COMPLETED');
  }

  /** Public status view (masked). Safe to send to the browser. */
  async getStatus(tenantId: string): Promise<ConnectionStatusView> {
    const conn = await this.prisma.greythrConnection.findUnique({ where: { tenantId } });
    if (!conn || conn.status === ConnectionStatus.DISABLED) {
      return {
        connected: false,
        status: conn?.status ?? null,
        domain: null,
        clientId: null,
        secretMask: null,
        baselineComplete: false,
        lastSyncAt: null,
      };
    }
    return this.toStatusView(conn);
  }

  private toStatusView(conn: GreythrConnection): ConnectionStatusView {
    return {
      connected: conn.status === ConnectionStatus.CONNECTED,
      status: conn.status,
      domain: conn.domain,
      clientId: conn.clientId,
      // Masked hint only — proves a secret is stored without revealing any of it.
      secretMask: '•'.repeat(8),
      baselineComplete: conn.baselineComplete,
      lastSyncAt: conn.lastSyncAt ? conn.lastSyncAt.toISOString() : null,
    };
  }
}
