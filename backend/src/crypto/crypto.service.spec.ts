import { randomBytes } from 'crypto';
import { CryptoService } from './crypto.service';
import { KeyProvider } from './key-provider';

class FixedKeyProvider implements KeyProvider {
  constructor(private readonly key: Buffer) {}
  getKey(): Buffer {
    return this.key;
  }
}

describe('CryptoService (AES-256-GCM)', () => {
  const key = randomBytes(32);
  const crypto = new CryptoService(new FixedKeyProvider(key));

  it('round-trips a secret', () => {
    const secret = 'super-secret-client-secret-123';
    const enc = crypto.encrypt(secret);
    expect(enc.split('.')).toHaveLength(3);
    expect(enc).not.toContain(secret);
    expect(crypto.decrypt(enc)).toBe(secret);
  });

  it('produces a different ciphertext each time (random IV)', () => {
    const a = crypto.encrypt('same');
    const b = crypto.encrypt('same');
    expect(a).not.toEqual(b);
    expect(crypto.decrypt(a)).toBe('same');
    expect(crypto.decrypt(b)).toBe('same');
  });

  it('throws on tampered ciphertext (GCM auth tag)', () => {
    const enc = crypto.encrypt('tamper-me');
    const [iv, tag, ct] = enc.split('.');
    // Flip a byte in the ciphertext.
    const buf = Buffer.from(ct, 'base64');
    buf[0] ^= 0xff;
    const tampered = [iv, tag, buf.toString('base64')].join('.');
    expect(() => crypto.decrypt(tampered)).toThrow();
  });

  it('throws when decrypting with the wrong key', () => {
    const enc = crypto.encrypt('wrong-key-test');
    const other = new CryptoService(new FixedKeyProvider(randomBytes(32)));
    expect(() => other.decrypt(enc)).toThrow();
  });
});
