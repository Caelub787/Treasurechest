import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `${salt.toString('base64')}.${key.toString('base64')}`;
}

export async function checkPassword(password, stored) {
  const [salt, key] = stored.split('.').map((part) => Buffer.from(part, 'base64'));
  return crypto.timingSafeEqual(await scrypt(password, salt, 64), key);
}

export const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
export const randomToken = () => crypto.randomBytes(32).toString('base64url');
export const sameText = (a, b) =>
  crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

// Reversible encryption, for the things the site has to be able to read back:
// YouTube tokens, the family password, and the passwords shown on the admin page.
export function makeVault(secret) {
  const key = crypto.createHash('sha256').update(secret).digest();
  return {
    seal(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },
    // Returns null if SECRET_KEY has changed since the text was sealed.
    open(sealed) {
      try {
        const raw = Buffer.from(sealed, 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
      } catch {
        return null;
      }
    },
    fingerprint: (text) => crypto.createHmac('sha256', key).update(text).digest('hex'),
  };
}
