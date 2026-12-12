/**
 * Storage facade. `getStorage()` returns the configured driver (STORAGE_DRIVER=local|s3).
 *
 * URL shape note: the local driver returns RELATIVE signed URLs (`/api/storage/local-get?token=...`)
 * so phones on the venue LAN resolve them against whatever host served the page. Server-side
 * consumers that need an absolute URL (e.g. the UGC FFmpeg worker) must wrap it with `toAbsoluteUrl()`.
 * The S3 driver already returns absolute presigned URLs (unchanged by `toAbsoluteUrl`).
 */
import { getEnv } from '@/server/env';
import { createLocalStorageDriver } from '@/server/storage/local-driver';
import { createS3StorageDriver } from '@/server/storage/s3-driver';

export {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  contentTypeForKey,
  isStorageNotFoundError,
  isValidStorageKey,
} from '@/server/storage/keys';

export type StorageDriverName = 'local' | 's3';

export interface StorageDriver {
  readonly driver: StorageDriverName;
  /** Signed PUT URL (default TTL 300 s). The client must send `Content-Type: contentType`. */
  getSignedPutUrl(key: string, contentType: string, ttlSeconds?: number): Promise<string>;
  /** Signed GET URL (default TTL 300 s). Local driver: relative URL with Range support. */
  getSignedGetUrl(key: string, ttlSeconds?: number): Promise<string>;
  /** Throws StorageObjectNotFoundError when the object is missing. */
  getObjectBuffer(key: string): Promise<Buffer>;
  putObjectBuffer(key: string, buffer: Buffer, contentType: string): Promise<void>;
  /** Idempotent: missing objects are ignored. */
  deleteObject(key: string): Promise<void>;
  objectExists(key: string): Promise<boolean>;
}

type GlobalWithStorage = typeof globalThis & {
  __hackstageStorage?: { name: StorageDriverName; driver: StorageDriver };
};
const globalForStorage = globalThis as GlobalWithStorage;

export function getStorage(): StorageDriver {
  const name = getEnv().STORAGE_DRIVER;
  const cached = globalForStorage.__hackstageStorage;
  if (cached && cached.name === name) return cached.driver;
  const driver = name === 's3' ? createS3StorageDriver() : createLocalStorageDriver();
  globalForStorage.__hackstageStorage = { name, driver };
  return driver;
}

/** Alias for readability at call sites. */
export const getStorageDriver = getStorage;

/** Prefixes relative URLs with APP_BASE_URL; absolute URLs are returned unchanged. */
export function toAbsoluteUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  return new URL(url, getEnv().APP_BASE_URL).toString();
}

/** Server-generated key for an uploaded track: `tracks/{trackId}/{uuid}.{ext}`. */
export function buildTrackStorageKey(trackId: string, objectId: string, ext: 'mp3' | 'wav' | 'flac'): string {
  return `tracks/${trackId}/${objectId}.${ext}`;
}
