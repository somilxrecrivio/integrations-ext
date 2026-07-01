'use server';

import { revalidatePath } from 'next/cache';
import {
  connect as apiConnect,
  disconnect as apiDisconnect,
  type ApiError,
  type ConnectionStatusView,
} from '@/lib/api';

export interface ConnectResult {
  ok: boolean;
  status?: ConnectionStatusView;
  error?: ApiError;
}

/**
 * Server action for Test & Save / reconnect. Runs on the server, so the tenant/
 * session seam (x-tenant-id in dev) never touches the browser.
 */
export async function connectAction(
  input: { domain: string; clientId: string; clientSecret: string },
  reconnect: boolean,
): Promise<ConnectResult> {
  try {
    const status = await apiConnect(input, { reconnect });
    revalidatePath('/integrations/greythr');
    return { ok: true, status };
  } catch (e) {
    const err = e as ApiError;
    return {
      ok: false,
      error: { code: err.code, message: err.message ?? 'Connection failed.' },
    };
  }
}

export async function disconnectAction(): Promise<{ ok: boolean }> {
  await apiDisconnect();
  revalidatePath('/integrations/greythr');
  return { ok: true };
}
