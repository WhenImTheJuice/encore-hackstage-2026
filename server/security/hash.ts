/**
 * Hashing primitives. All digests are lowercase hex SHA-256 (matches SQL CHECK `^[a-f0-9]{64}$`).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { getEnv } from '@/server/env';

const HEX_RE = /^[0-9a-fA-F]*$/;

export function sha256Hex(input: Buffer | Uint8Array | string): string {
  const hash = createHash('sha256');
  if (typeof input === 'string') hash.update(input, 'utf8');
  else hash.update(input);
  return hash.digest('hex');
}

/**
 * SHA-256(salt || value), lowercase hex. Salt defaults to HASH_SALT.
 * Used for ticket codes, anonymous voter tokens and client keys (zero raw identifiers stored).
 */
export function saltedHash(value: string, salt?: string): string {
  const effectiveSalt = salt ?? getEnv().HASH_SALT;
  return createHash('sha256').update(effectiveSalt, 'utf8').update(value, 'utf8').digest('hex');
}

/** Canonical ticket code normalization shared by CSV import and voter verification. */
export function normalizeTicketCode(code: string): string {
  return code.trim().toUpperCase();
}

/** Salted hash of a normalized ticket code (what is stored in ticket_codes.code_hash). */
export function hashTicketCode(code: string, salt?: string): string {
  return saltedHash(normalizeTicketCode(code), salt);
}

/** Constant-time comparison of two hex strings. Returns false on length mismatch or non-hex input. */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) return false;
  if (!HEX_RE.test(a) || !HEX_RE.test(b)) return false;
  const bufA = Buffer.from(a.toLowerCase(), 'hex');
  const bufB = Buffer.from(b.toLowerCase(), 'hex');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Constant-time comparison of arbitrary strings (e.g. DASHBOARD_DEMO_KEY).
 * Both sides are hashed first so neither length nor content leaks through timing.
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const digestA = createHash('sha256').update(a, 'utf8').digest();
  const digestB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(digestA, digestB) && a.length === b.length;
}
