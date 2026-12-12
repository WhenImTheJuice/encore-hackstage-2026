/**
 * Storage key rules shared by every driver. Keys are generated server-side
 * (e.g. `tracks/{trackId}/{uuid}.mp3`) but are still validated defensively.
 */
export class InvalidStorageKeyError extends Error {
  constructor() {
    super('Invalid storage key');
    this.name = 'InvalidStorageKeyError';
  }
}

export class StorageObjectNotFoundError extends Error {
  constructor() {
    super('Storage object not found');
    this.name = 'StorageObjectNotFoundError';
  }
}

/**
 * Name-based check: in Next.js each route bundle may hold its own copy of this module while the
 * driver is cached on globalThis, so `instanceof` is not reliable across routes.
 */
export function isStorageNotFoundError(err: unknown): boolean {
  return err instanceof StorageObjectNotFoundError || (err instanceof Error && err.name === 'StorageObjectNotFoundError');
}

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

export function isValidStorageKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length === 0 || key.length > 512) return false;
  if (!KEY_RE.test(key)) return false;
  return !key.split('/').some((segment) => segment === '.' || segment === '..' || segment.startsWith('..'));
}

export function assertValidStorageKey(key: string): void {
  if (!isValidStorageKey(key)) throw new InvalidStorageKeyError();
}

const EXT_CONTENT_TYPES: Readonly<Record<string, string>> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  json: 'application/json',
};

export function contentTypeForKey(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  return EXT_CONTENT_TYPES[ext] ?? 'application/octet-stream';
}
