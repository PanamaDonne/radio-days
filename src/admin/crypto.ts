import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

import { ADMIN } from "./errors.ts";

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_LEN = 32;

export function dataKeyFromEnv(env: NodeJS.ProcessEnv): Buffer | null {
  const raw = env.RADIO_DAYS_ADMIN_DATA_KEY;
  if (raw === undefined || raw.trim().length === 0) return null;
  const decoded = Buffer.from(raw.trim(), "base64");
  if (decoded.length !== 32) return null;
  return decoded;
}

export function sealBytes(plaintext: Buffer, key: Buffer): Buffer {
  if (key.length !== 32) throw new Error(ADMIN.dataKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([1]), iv, tag, ciphertext]);
}

export function openBytes(blob: Buffer, key: Buffer): Buffer {
  if (key.length !== 32 || blob.length < 1 + 12 + 16 || blob[0] !== 1) throw new Error(ADMIN.unreadable);
  const iv = blob.subarray(1, 13);
  const tag = blob.subarray(13, 29);
  const ciphertext = blob.subarray(29);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error(ADMIN.unreadable);
  }
}

export function hashPairingKey(pairingKey: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(pairingKey, salt, SCRYPT_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${derived.toString("base64")}`;
}

export function presentedKeyMatches(presented: string, hash: string | null): boolean {
  if (hash === null || presented.length === 0 || presented.length > 256) return false;
  const match = /^scrypt\$16384\$8\$1\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/.exec(hash);
  if (match === null) return false;
  const saltB64 = match[1];
  const keyB64 = match[2];
  if (saltB64 === undefined || keyB64 === undefined) return false;
  const salt = Buffer.from(saltB64, "base64");
  const expected = Buffer.from(keyB64, "base64");
  if (salt.length !== 16 || expected.length !== SCRYPT_LEN) return false;
  const derived = scryptSync(presented, salt, SCRYPT_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return timingSafeEqual(derived, expected);
}
