/**
 * A candidate mapped from a greytHR employee. This is the minimal shape the BGV
 * flow needs; it is stored as the Verification.candidate JSON. Keep it lean — it
 * holds candidate PII, so we only carry what the pipeline requires.
 */
export interface Candidate {
  externalId: string; // greytHR employeeId — the idempotency key
  name: string;
  email?: string;
  employeeNo?: string;
  dateOfJoining?: string;
}
