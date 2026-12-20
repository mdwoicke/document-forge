// Password hashing (scrypt) and secret encryption (AES-256-GCM with data/secret.key).
import { scrypt, scryptSync, randomBytes, timingSafeEqual, createCipheriv, createDecipheriv, randomInt } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** verifyPassword on the libuv thread pool, so a sign-in never blocks other requests. */
export function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return Promise.resolve(false);
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  return new Promise((resolve) => {
    scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) }, (err, actual) => {
      resolve(!err && actual.length === expected.length && timingSafeEqual(actual, expected));
    });
  });
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
/** Random password without look-alike characters (no 0/O, 1/l/I). */
export function randomPassword(length = 14): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/** The data key from FORGE_SECRET_KEY: 32 bytes written as base64 (44 characters) or hex (64 characters). */
export function keyFromEnvironment(value: string | undefined): Buffer | undefined {
  const v = (value ?? '').trim();
  if (!v) return undefined;
  const key = /^[0-9a-fA-F]{64}$/.test(v) ? Buffer.from(v, 'hex') : Buffer.from(v, 'base64');
  if (key.length !== 32) throw new Error('FORGE_SECRET_KEY must be 32 bytes written as base64 (44 characters) or hex (64 characters).');
  return key;
}

/**
 * The data key. FORGE_SECRET_KEY wins when it is set, so the key can live outside the data folder (file permissions do
 * not protect data/secret.key on Windows). Otherwise data/secret.key, created with 32 random bytes on first run.
 * If both exist and differ the server refuses to start rather than make the stored secrets unreadable.
 */
export function loadSecretKey(dataDir: string, env: string | undefined = process.env.FORGE_SECRET_KEY): Buffer {
  const path = join(dataDir, 'secret.key');
  const fromEnv = keyFromEnvironment(env);
  if (fromEnv) {
    if (existsSync(path) && !readFileSync(path).equals(fromEnv)) {
      throw new Error(`FORGE_SECRET_KEY is set but differs from the key in ${path}, which encrypted the data already stored. Set FORGE_SECRET_KEY to that file's key (base64), or remove the variable.`);
    }
    return fromEnv;
  }
  if (!existsSync(path)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path, randomBytes(32), { mode: 0o600 });
  }
  const key = readFileSync(path);
  if (key.length !== 32) throw new Error(`The secret key file ${path} is not 32 bytes long. Restore it from a backup or delete it and re-enter every stored secret.`);
  return key;
}

export interface Sealed { iv: string; tag: string; ciphertext: string }

export function seal(key: Buffer, plaintext: string, aad: string): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ct.toString('base64') };
}

export function open(key: Buffer, s: Sealed, aad: string): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(s.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(s.ciphertext, 'base64')), decipher.final()]).toString('utf8');
}
