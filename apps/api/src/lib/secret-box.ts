import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { env } from '../env';

/*
 * Keeps small secrets (a Discord webhook address) encrypted in the database with AES-256-GCM, so
 * a copy of the database alone does not give them away. The key is derived from the server's own
 * secret (BETTER_AUTH_SECRET), which means changing that secret makes saved addresses unreadable:
 * they would have to be pasted in again.
 */

const VERSION = 'v1';
let cachedKey: Buffer | null = null;

function key(): Buffer {
  cachedKey ??= Buffer.from(
    hkdfSync('sha256', env.BETTER_AUTH_SECRET, 'atlas-ink-secret-box', 'world-webhook-url', 32),
  );
  return cachedKey;
}

/** `v1.<iv>.<tag>.<ciphertext>`, each part base64url. A fresh random IV makes every seal differ. */
export function sealSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, data]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
}

/** The text sealed above, or null if it was altered or sealed with another secret. */
export function openSecret(sealed: string): string | null {
  const [version, iv, tag, data] = sealed.split('.');
  if (version !== VERSION || !iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}
