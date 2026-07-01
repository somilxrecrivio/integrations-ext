/**
 * Backend API client used by the dashboard.
 *
 * SEAM: tenant/session forwarding. In production these calls run with the
 * authenticated user's session and the backend derives the tenant from real
 * auth. For local dev we forward a fixed tenant via the `x-tenant-id` header
 * (read from DEV_TENANT_ID). Swap this header for the real session/JWT when
 * wiring Recrivio auth — nothing else on the frontend changes.
 */

const BACKEND = process.env.BACKEND_BASE_URL ?? 'http://localhost:3000';
const DEV_TENANT_ID = process.env.DEV_TENANT_ID ?? 'tenant-acme';

export interface ConnectionStatusView {
  connected: boolean;
  status: 'CONNECTED' | 'BROKEN' | 'DISABLED' | null;
  domain: string | null;
  clientId: string | null;
  secretMask: string | null;
  baselineComplete: boolean;
  lastSyncAt: string | null;
}

export interface ApiError {
  code?: string;
  message: string;
}

function authHeaders(): Record<string, string> {
  // --- SEAM: replace with real session forwarding in production. ---
  return { 'x-tenant-id': DEV_TENANT_ID };
}

export async function getConnection(): Promise<ConnectionStatusView> {
  const res = await fetch(`${BACKEND}/integrations/greythr/connection`, {
    headers: authHeaders(),
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Failed to load connection status (${res.status}).`);
  }
  return res.json();
}

export interface ConnectInput {
  domain: string;
  clientId: string;
  clientSecret: string;
}

/**
 * POST connect (or reconnect). Returns the status view on success; throws an
 * ApiError carrying the backend's machine-readable `code` on failure so the UI
 * can render precise copy.
 */
export async function connect(
  input: ConnectInput,
  opts?: { reconnect?: boolean },
): Promise<ConnectionStatusView> {
  const path = opts?.reconnect
    ? '/integrations/greythr/reconnect'
    : '/integrations/greythr/connect';
  const res = await fetch(`${BACKEND}${path}`, {
    method: 'POST',
    headers: { ...authHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: ApiError = {
      code: data?.code,
      message: data?.message ?? 'Connection failed.',
    };
    throw err;
  }
  return data;
}

export async function disconnect(): Promise<void> {
  const res = await fetch(`${BACKEND}/integrations/greythr/connection`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error(`Disconnect failed (${res.status}).`);
}

export type VerificationStatus =
  | 'PENDING_CONSENT'
  | 'NEEDS_DATA'
  | 'READY'
  | 'RUNNING'
  | 'COMPLETED'
  | 'CANCELLED';

export interface Verification {
  id: string;
  externalId: string;
  status: VerificationStatus;
  candidate: { name?: string; email?: string; employeeNo?: string } | null;
  consentAt: string | null;
  createdAt: string;
}

/** Recent verifications for the current tenant. Returns [] if the call fails. */
export async function getVerifications(): Promise<Verification[]> {
  try {
    const res = await fetch(`${BACKEND}/verifications`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}
