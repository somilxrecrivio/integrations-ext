/**
 * Boot-time environment validation. Fails fast with an actionable message so a
 * misconfigured deploy never starts serving with, e.g., a missing encryption key.
 */

export interface AppEnv {
  PORT: number;
  APP_BASE_URL: string;
  GREYTHR_BASE_URL: string;
  POLL_INTERVAL_MS: number;
  DATABASE_URL: string;
  REDIS_HOST: string;
  REDIS_PORT: number;
  ENCRYPTION_KEY: string;
}

function required(env: Record<string, unknown>, key: string): string {
  const value = env[key];
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new Error(
      `[config] Missing required environment variable "${key}". ` +
        `Copy backend/.env.example to backend/.env and fill it in.`,
    );
  }
  return String(value);
}

function requiredInt(env: Record<string, unknown>, key: string): number {
  const raw = required(env, key);
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`[config] "${key}" must be a positive integer, got "${raw}".`);
  }
  return n;
}

export function validateEnv(env: Record<string, unknown>): AppEnv {
  const encryptionKey = required(env, 'ENCRYPTION_KEY');

  // Validate the encryption key shape here so decryption never fails silently later.
  // Expected: "base64:<32-byte base64>".
  const b64 = encryptionKey.startsWith('base64:')
    ? encryptionKey.slice('base64:'.length)
    : encryptionKey;
  const keyBytes = Buffer.from(b64, 'base64');
  if (keyBytes.length !== 32) {
    throw new Error(
      `[config] ENCRYPTION_KEY must decode to exactly 32 bytes (got ${keyBytes.length}). ` +
        `Generate one with: node -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"`,
    );
  }

  return {
    PORT: requiredInt(env, 'PORT'),
    APP_BASE_URL: required(env, 'APP_BASE_URL'),
    GREYTHR_BASE_URL: required(env, 'GREYTHR_BASE_URL'),
    POLL_INTERVAL_MS: requiredInt(env, 'POLL_INTERVAL_MS'),
    DATABASE_URL: required(env, 'DATABASE_URL'),
    REDIS_HOST: required(env, 'REDIS_HOST'),
    REDIS_PORT: requiredInt(env, 'REDIS_PORT'),
    ENCRYPTION_KEY: encryptionKey,
  };
}
