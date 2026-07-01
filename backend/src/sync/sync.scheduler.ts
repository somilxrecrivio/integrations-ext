import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConnectionStatus } from '@prisma/client';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import {
  BaselineJobData,
  JOB_BASELINE,
  JOB_POLL,
  JOB_TRIGGER,
  PollJobData,
  pollJobId,
  SYNC_QUEUE,
  TriggerJobData,
  triggerJobId,
} from './sync.constants';

/**
 * Owns all BullMQ enqueue/schedule operations for sync (architecture.md §7).
 *
 *  - one repeatable poll job per tenant, keyed by a stable jobId so a tenant can
 *    never accumulate duplicate schedules;
 *  - baseline + trigger one-shot jobs;
 *  - boot-time reconciliation so restarts and multiple instances are safe.
 */
@Injectable()
export class SyncScheduler implements OnModuleInit {
  private readonly logger = new Logger(SyncScheduler.name);
  private readonly pollEveryMs: number;

  constructor(
    @InjectQueue(SYNC_QUEUE) private readonly queue: Queue,
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.pollEveryMs = Number(config.get<string>('POLL_INTERVAL_MS'));
  }

  /** On boot, reconcile schedules against CONNECTED connections. */
  async onModuleInit(): Promise<void> {
    await this.reconcile();
  }

  /** Default job options: retry with exponential backoff, clean up completed jobs. */
  private oneShotOpts(jobId: string) {
    return {
      jobId,
      attempts: 5,
      backoff: { type: 'exponential' as const, delay: 5_000 },
      removeOnComplete: true,
      removeOnFail: 100,
    };
  }

  async enqueueBaseline(tenantId: string): Promise<void> {
    await this.queue.add(
      JOB_BASELINE,
      { tenantId } satisfies BaselineJobData,
      this.oneShotOpts(`baseline:${tenantId}`),
    );
    this.logger.log(`sync.baseline.enqueued tenant=${tenantId}`);
  }

  /**
   * Enqueue a trigger for a specific employee. jobId `greythr:{tenantId}:{externalId}`
   * gives layer-1 idempotency: a duplicate trigger for the same employee is
   * deduped by BullMQ before it ever runs.
   */
  async enqueueTrigger(tenantId: string, data: TriggerJobData): Promise<void> {
    await this.queue.add(
      JOB_TRIGGER,
      data,
      this.oneShotOpts(triggerJobId(tenantId, data.candidate.externalId)),
    );
  }

  /** Register (idempotently) the tenant's repeatable poll job. */
  async registerPoll(tenantId: string): Promise<void> {
    const jobId = pollJobId(tenantId);
    // Remove any existing schedule for this tenant first so a changed interval
    // or stale schedule can't leave two repeatables behind.
    await this.removePoll(tenantId);
    await this.queue.add(
      JOB_POLL,
      { tenantId } satisfies PollJobData,
      {
        repeat: { every: this.pollEveryMs },
        jobId,
        removeOnComplete: true,
        removeOnFail: 100,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
      },
    );
    this.logger.log(
      `sync.poll.registered tenant=${tenantId} every=${this.pollEveryMs}ms`,
    );
  }

  /** Remove the tenant's repeatable poll job (disconnect / broken). */
  async removePoll(tenantId: string): Promise<void> {
    const jobId = pollJobId(tenantId);
    const repeatables = await this.queue.getRepeatableJobs();
    for (const r of repeatables) {
      if (r.id === jobId || r.name === JOB_POLL) {
        if (r.id === jobId) {
          await this.queue.removeRepeatableByKey(r.key);
          this.logger.log(`sync.poll.removed tenant=${tenantId}`);
        }
      }
    }
  }

  /**
   * Boot reconciliation (restart-safe, multi-instance-safe):
   *  - ensure every CONNECTED connection has its poll job;
   *  - remove orphan repeatables whose tenant is no longer CONNECTED.
   */
  async reconcile(): Promise<void> {
    const connected = await this.prisma.greythrConnection.findMany({
      where: { status: ConnectionStatus.CONNECTED },
      select: { tenantId: true },
    });
    const connectedIds = new Set(connected.map((c) => c.tenantId));

    const repeatables = await this.queue.getRepeatableJobs();
    const scheduledIds = new Set<string>();

    // Remove orphans.
    for (const r of repeatables) {
      if (r.name !== JOB_POLL) continue;
      const tenantId = r.id?.startsWith('greythr-poll:')
        ? r.id.slice('greythr-poll:'.length)
        : undefined;
      if (!tenantId || !connectedIds.has(tenantId)) {
        await this.queue.removeRepeatableByKey(r.key);
        this.logger.log(`sync.reconcile.removed_orphan jobId=${r.id}`);
      } else {
        scheduledIds.add(tenantId);
      }
    }

    // Ensure missing schedules.
    for (const tenantId of connectedIds) {
      if (!scheduledIds.has(tenantId)) {
        await this.registerPoll(tenantId);
      }
    }
    this.logger.log(
      `sync.reconcile.done connected=${connectedIds.size} scheduled=${scheduledIds.size}`,
    );
  }
}
