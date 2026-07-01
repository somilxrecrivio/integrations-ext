import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { BgvService } from '../bgv/bgv.service';
import {
  JOB_BASELINE,
  JOB_POLL,
  JOB_TRIGGER,
  SYNC_QUEUE,
  TriggerJobData,
} from './sync.constants';
import { SyncService } from './sync.service';

/**
 * BullMQ worker for the sync queue. One worker handles all three job types; the
 * job name selects the handler. Retries/backoff come from the job options set at
 * enqueue time (attempts: 5, exponential backoff).
 */
@Processor(SYNC_QUEUE)
export class SyncProcessor extends WorkerHost {
  private readonly logger = new Logger(SyncProcessor.name);

  constructor(
    private readonly sync: SyncService,
    private readonly bgv: BgvService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case JOB_BASELINE:
        await this.sync.runBaseline(job.data.tenantId);
        return;
      case JOB_POLL:
        await this.sync.runPoll(job.data.tenantId);
        return;
      case JOB_TRIGGER: {
        const data = job.data as TriggerJobData;
        await this.bgv.trigger(data.tenantId, data.candidate);
        return;
      }
      default:
        this.logger.warn(`sync.processor.unknown_job name=${job.name}`);
    }
  }
}
