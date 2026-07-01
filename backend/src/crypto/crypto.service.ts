import { Inject, Injectable } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from 'crypto';
import { KEY_PROVIDER, KeyProvider } from './key-provider';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12; // 96-bit nonce, the standard/recommended size for GCM
const TAG_BYTES = 16;

/**
 * AES-256-GCM authenticated encryption for secrets at rest (architecture.md §4).
 *
 * Serialized form: "${ivB64}.${tagB64}.${ciphertextB64}".
 * GCM gives confidentiality AND tamper-detection in one pass; a fresh random IV
 * per call means the same plaintext never yields the same ciphertext.
 *
 * Only the greytHR client secret is ever passed through here — never logged,
 * never returned to the browser.
 */
@Injectable()
export class CryptoService {
  constructor(@Inject(KEY_PROVIDER) private readonly keyProvider: KeyProvider) {}

  encrypt(plaintext: string): string {
    const key = this.keyProvider.getKey();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGO, key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return [
      iv.toString('base64'),
      tag.toString('base64'),
      ciphertext.toString('base64'),
    ].join('.');
  }

  decrypt(serialized: string): string {
    const parts = serialized.split('.');
    if (parts.length !== 3) {
      throw new Error('CryptoService.decrypt: malformed ciphertext (expected 3 parts).');
    }
    const [ivB64, tagB64, ctB64] = parts;
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const ciphertext = Buffer.from(ctB64, 'base64');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new Error('CryptoService.decrypt: malformed IV or auth tag length.');
    }

    const key = this.keyProvider.getKey();
    const decipher = createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    // .final() throws if the auth tag does not verify (tamper / wrong key).
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
  }

  /**
   * Constant-time equality for opaque tokens (e.g. consent tokens) to avoid
   * timing side-channels on lookups. Not part of the AES path but lives here
   * with the other crypto primitives.
   */
  safeEqual(a: string, b: string): boolean {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ba.length !== bb.length) return false;
    return timingSafeEqual(ba, bb);
  }
}
