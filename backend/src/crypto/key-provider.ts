import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * SEAM: key source abstraction.
 *
 * The rest of the codebase depends only on this interface and never knows where
 * the key actually comes from. Local dev uses {@link EnvKeyProvider} (reads
 * ENCRYPTION_KEY from env). In production this is swapped for a Secrets
 * Manager / KMS-backed implementation without touching CryptoService.
 */
export interface KeyProvider {
  /** Returns the 32-byte AES-256 key. */
  getKey(): Buffer;
}

export const KEY_PROVIDER = Symbol('KEY_PROVIDER');

/**
 * Local-dev key provider: reads ENCRYPTION_KEY (base64, optionally "base64:"-
 * prefixed) from the environment. The value is validated at boot in
 * env.validation.ts, so this can assume a well-formed 32-byte key.
 *
 * TODO: SecretsManagerKeyProvider for production — fetch the key from AWS
 * Secrets Manager / KMS (with caching + rotation), keeping the same interface so
 * nothing else changes. See architecture.md §4 and §12.
 */
@Injectable()
export class EnvKeyProvider implements KeyProvider {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    const raw = config.get<string>('ENCRYPTION_KEY')!;
    const b64 = raw.startsWith('base64:') ? raw.slice('base64:'.length) : raw;
    this.key = Buffer.from(b64, 'base64');
    if (this.key.length !== 32) {
      // Defensive: env.validation.ts already checks this at boot.
      throw new Error('ENCRYPTION_KEY must decode to exactly 32 bytes.');
    }
  }

  getKey(): Buffer {
    return this.key;
  }
}
