/** Shared BullMQ queue + job names for the sync pipeline. */
export const SYNC_QUEUE = 'greythr-sync';

export const JOB_BASELINE = 'baseline';
export const JOB_POLL = 'poll';
export const JOB_TRIGGER = 'trigger';

/** Stable jobId for a tenant's repeatable poll — one schedule per tenant, ever. */
export const pollJobId = (tenantId: string) => `greythr-poll:${tenantId}`;

/** Stable jobId for a trigger — layer-1 idempotency (dedupes duplicate triggers). */
export const triggerJobId = (tenantId: string, externalId: string) =>
  `greythr:${tenantId}:${externalId}`;

/** Job payloads. */
export interface BaselineJobData {
  tenantId: string;
}
export interface PollJobData {
  tenantId: string;
}
export interface TriggerJobData {
  tenantId: string;
  candidate: import('../bgv/candidate').Candidate;
}
