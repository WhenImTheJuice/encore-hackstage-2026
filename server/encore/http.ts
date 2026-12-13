import { ZodError, type ZodTypeAny, type z } from 'zod';
import type { ApiErrorCode } from '@/shared/contracts';
import { internalError, jsonError } from '@/server/security/api-response';

const MAX_JSON_BODY_BYTES = 32 * 1024;

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function errorCodeForStatus(status: number): ApiErrorCode {
  switch (status) {
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 413:
      return 'payload_too_large';
    case 415:
      return 'unsupported_media_type';
    case 429:
      return 'rate_limited';
    default:
      return 'bad_request';
  }
}

/** Reads the request body stream into memory, aborting as soon as it exceeds `maxBytes`. */
export async function readBodyCapped(
  req: Request,
  maxBytes: number,
  tooLargeMessage: string,
): Promise<Buffer> {
  const declared = req.headers.get('content-length');
  if (declared !== null) {
    const n = Number(declared);
    if (!Number.isFinite(n) || n < 0) throw new HttpError(400, 'Date invalide.');
    if (n > maxBytes) throw new HttpError(413, tooLargeMessage);
  }
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new HttpError(413, tooLargeMessage);
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Date invalide.');
  }
  return Buffer.concat(chunks, total);
}

/** One wrapper for the Encore routes: friendly Romanian errors, never a stack trace. */
export async function handle(scope: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError) return jsonError(err.status, errorCodeForStatus(err.status), err.message);
    if (err instanceof ZodError) return jsonError(400, 'bad_request', err.issues[0]?.message ?? 'Date invalide.');
    const code = (err as { code?: string }).code;
    if (code === '23514' || code === '22P02' || code === '22007' || code === '22008') return jsonError(400, 'bad_request', 'Date invalide.');
    return internalError(scope, err);
  }
}

export async function body<S extends ZodTypeAny>(req: Request, schema: S): Promise<z.infer<S>> {
  const buf = await readBodyCapped(req, MAX_JSON_BODY_BYTES, 'Prea mult text.');
  const raw = buf.toString('utf8');
  let data: unknown;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new HttpError(400, 'Date invalide.');
  }
  return schema.parse(data);
}
