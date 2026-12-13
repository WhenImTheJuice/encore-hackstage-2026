import { PLATFORM_LIMITS } from '@/shared/taxonomy';
import { getEnv } from '@/server/env';
import { enforceRateLimit, internalError, jsonError, jsonOk } from '@/server/security/api-response';
import { getStorage } from '@/server/storage';
import {
  putLocalObjectBufferExclusive,
  StorageObjectAlreadyExistsError,
  verifyLocalStorageToken,
} from '@/server/storage/local-driver';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function baseMime(value: string | null): string {
  return (value ?? '').split(';')[0]!.trim().toLowerCase();
}

class BodyTooLargeError extends Error {}

/** Reads the request body into memory, aborting as soon as it exceeds `maxBytes`. */
async function readBodyCapped(req: Request, maxBytes: number): Promise<Buffer> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

export async function PUT(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'storage:local-put', 30, 60_000);
  if (limited) return limited;

  if (getEnv().STORAGE_DRIVER !== 'local') {
    return jsonError(404, 'not_found', 'Ruta nu este disponibilă.');
  }

  const token = new URL(req.url).searchParams.get('token');
  const claims = verifyLocalStorageToken(token, 'put');
  if (!claims) {
    return jsonError(403, 'forbidden', 'Link de încărcare invalid sau expirat.');
  }

  // Prevent replay / TOCTOU overwrite of an already-uploaded object.
  try {
    const exists = await getStorage().objectExists(claims.key);
    if (exists) {
      return jsonError(409, 'conflict', 'Fișierul a fost deja încărcat pentru acest token.');
    }
  } catch (err) {
    return internalError('storage:local-put:exists', err);
  }

  const maxBytes = Math.min(claims.maxBytes, PLATFORM_LIMITS.MAX_UPLOAD_BYTES);
  const declaredLength = req.headers.get('content-length');
  if (declaredLength !== null) {
    const n = Number(declaredLength);
    if (!Number.isFinite(n) || n < 0) return jsonError(400, 'bad_request', 'Content-Length invalid.');
    if (n > maxBytes) return jsonError(413, 'payload_too_large', 'Fișierul depășește limita de 25 MB.');
  }

  const contentType = baseMime(req.headers.get('content-type'));
  if (claims.contentType && contentType !== baseMime(claims.contentType)) {
    return jsonError(415, 'unsupported_media_type', 'Content-Type nu corespunde celui semnat la inițializare.');
  }

  let body: Buffer;
  try {
    body = await readBodyCapped(req, maxBytes);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonError(413, 'payload_too_large', 'Fișierul depășește limita de 25 MB.');
    }
    return jsonError(400, 'bad_request', 'Încărcarea a fost întreruptă.');
  }
  if (body.length === 0) return jsonError(400, 'bad_request', 'Fișierul este gol.');

  try {
    await putLocalObjectBufferExclusive(claims.key, body);
    return jsonOk({ ok: true, sizeBytes: body.length });
  } catch (err) {
    if (err instanceof StorageObjectAlreadyExistsError) {
      return jsonError(409, 'conflict', 'Fișierul a fost deja încărcat pentru acest token.');
    }
    return internalError('storage:local-put', err);
  }
}
