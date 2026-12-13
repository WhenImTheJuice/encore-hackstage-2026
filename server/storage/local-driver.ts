/**
 * Local filesystem storage driver.
 *
 * Signed URLs point at `/api/storage/local-put` and `/api/storage/local-get` with an HMAC token
 * (LOCAL_STORAGE_SIGNING_SECRET) bound to { op, key, contentType, maxBytes } that expires after
 * 300 s by default. Paths are resolved under LOCAL_STORAGE_DIR and checked with resolve+startsWith.
 */
import { randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { link, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';
import { getEnv, getLocalStorageRoot } from '@/server/env';
import { createSignedToken, verifySignedToken } from '@/server/security/auth';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  assertValidStorageKey,
  contentTypeForKey,
  isValidStorageKey,
} from '@/server/storage/keys';
import type { StorageDriver } from '@/server/storage/index';

export const LOCAL_PUT_ROUTE = '/api/storage/local-put';
export const LOCAL_GET_ROUTE = '/api/storage/local-get';
const DEFAULT_TTL_SECONDS = PLATFORM_LIMITS.SIGNED_URL_TTL_SECONDS;

export type LocalStorageOp = 'put' | 'get';

export interface LocalStorageTokenClaims {
  op: LocalStorageOp;
  key: string;
  contentType: string;
  maxBytes: number;
  exp: number;
}

interface LocalTokenPayload extends Record<string, unknown> {
  typ: 'storage';
  op: LocalStorageOp;
  key: string;
  ct: string;
  max: number;
}

function signingSecret(): string {
  const secret = getEnv().LOCAL_STORAGE_SIGNING_SECRET;
  if (!secret) throw new Error('LOCAL_STORAGE_SIGNING_SECRET is not configured');
  return secret;
}

function clampTtl(ttlSeconds: number | undefined): number {
  const ttl = ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!Number.isFinite(ttl) || ttl <= 0) return DEFAULT_TTL_SECONDS;
  return Math.min(Math.floor(ttl), 24 * 60 * 60);
}

export function createLocalStorageToken(
  op: LocalStorageOp,
  key: string,
  contentType: string,
  ttlSeconds: number = DEFAULT_TTL_SECONDS,
  maxBytes: number = PLATFORM_LIMITS.MAX_UPLOAD_BYTES,
): string {
  assertValidStorageKey(key);
  const payload: LocalTokenPayload = { typ: 'storage', op, key, ct: contentType, max: maxBytes };
  return createSignedToken(payload, clampTtl(ttlSeconds), signingSecret());
}

/** Verifies signature, expiry, operation and key shape. Returns null on any failure. */
export function verifyLocalStorageToken(
  token: string | null | undefined,
  expectedOp: LocalStorageOp,
): LocalStorageTokenClaims | null {
  let secret: string;
  try {
    secret = signingSecret();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[storage:local-driver] signingSecret unavailable: ${msg}`);
    return null;
  }
  const payload = verifySignedToken<LocalTokenPayload>(token, secret);
  if (!payload || payload.typ !== 'storage' || payload.op !== expectedOp) return null;
  if (!isValidStorageKey(payload.key) || typeof payload.ct !== 'string' || payload.ct.trim().length === 0) {
    return null;
  }
  const maxBytes =
    typeof payload.max === 'number' && payload.max > 0
      ? Math.min(payload.max, PLATFORM_LIMITS.MAX_UPLOAD_BYTES)
      : PLATFORM_LIMITS.MAX_UPLOAD_BYTES;
  return { op: payload.op, key: payload.key, contentType: payload.ct, maxBytes, exp: payload.exp };
}

/** Resolves a storage key to an absolute path strictly inside LOCAL_STORAGE_DIR. */
export function resolveLocalPath(key: string): string {
  assertValidStorageKey(key);
  const root = getLocalStorageRoot();
  const full = path.resolve(root, key);
  if (full === root || !full.startsWith(root + path.sep)) throw new InvalidStorageKeyError();
  return full;
}

export class StorageObjectAlreadyExistsError extends Error {
  constructor(message = 'Object already exists') {
    super(message);
    this.name = 'StorageObjectAlreadyExistsError';
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function isAlreadyExists(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'EEXIST';
}

/**
 * Atomically writes a local object ONLY if `key` does not already exist.
 * Writes bytes to a unique temp file, then hard-links into place via `link(tmp, full)`
 * and always unlinks `tmp`. Eliminates TOCTOU overwrite races on single-use PUT tokens.
 */
export async function putLocalObjectBufferExclusive(key: string, buffer: Buffer): Promise<void> {
  const full = resolveLocalPath(key);
  await mkdir(path.dirname(full), { recursive: true });
  const tmp = `${full}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, buffer, { mode: 0o600 });
    try {
      await link(tmp, full);
    } catch (err) {
      if (isAlreadyExists(err)) {
        throw new StorageObjectAlreadyExistsError();
      }
      throw err;
    }
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

export async function statLocalObject(key: string): Promise<{ size: number; mtime: Date } | null> {
  try {
    const s = await stat(resolveLocalPath(key));
    return s.isFile() ? { size: s.size, mtime: s.mtime } : null;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

/** Opens an inclusive byte range [start, end] for streaming (Range support in local-get). */
export function openLocalObjectStream(key: string, start?: number, end?: number): ReadStream {
  return createReadStream(resolveLocalPath(key), { start, end });
}

export function createLocalStorageDriver(): StorageDriver {
  return {
    driver: 'local',

    async getSignedPutUrl(key, contentType, ttlSeconds = DEFAULT_TTL_SECONDS) {
      const token = createLocalStorageToken('put', key, contentType, ttlSeconds);
      return `${LOCAL_PUT_ROUTE}?token=${encodeURIComponent(token)}`;
    },

    async getSignedGetUrl(key, ttlSeconds = DEFAULT_TTL_SECONDS) {
      const token = createLocalStorageToken('get', key, contentTypeForKey(key), ttlSeconds);
      return `${LOCAL_GET_ROUTE}?token=${encodeURIComponent(token)}`;
    },

    async getObjectBuffer(key) {
      try {
        return await readFile(resolveLocalPath(key));
      } catch (err) {
        if (isNotFound(err)) throw new StorageObjectNotFoundError();
        throw err;
      }
    },

    async putObjectBuffer(key, buffer) {
      const full = resolveLocalPath(key);
      await mkdir(path.dirname(full), { recursive: true });
      const tmp = `${full}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, buffer, { mode: 0o600 });
        await rename(tmp, full);
      } catch (err) {
        await unlink(tmp).catch(() => undefined);
        throw err;
      }
    },

    async deleteObject(key) {
      try {
        await unlink(resolveLocalPath(key));
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
    },

    async objectExists(key) {
      return (await statLocalObject(key)) !== null;
    },
  };
}
