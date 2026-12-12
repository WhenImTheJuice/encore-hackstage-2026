import { Readable } from 'node:stream';
import { getEnv } from '@/server/env';
import { enforceRateLimit, internalError, jsonError } from '@/server/security/api-response';
import { openLocalObjectStream, statLocalObject, verifyLocalStorageToken } from '@/server/storage/local-driver';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ByteRange = { start: number; end: number };

/**
 * Parses a single `bytes=` range (RFC 9110). Returns null to serve the full body
 * (no header or multi-range, which we are allowed to ignore) and 'unsatisfiable' for 416.
 */
function parseRange(header: string | null, size: number): ByteRange | null | 'unsatisfiable' {
  if (!header) return null;
  const value = header.trim();
  if (!value.toLowerCase().startsWith('bytes=') || value.includes(',')) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match) return 'unsatisfiable';
  const [, rawStart = '', rawEnd = ''] = match;
  if (rawStart === '' && rawEnd === '') return 'unsatisfiable';

  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  let end = rawEnd === '' ? size - 1 : Number(rawEnd);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return 'unsatisfiable';
  if (start >= size || start > end) return 'unsatisfiable';
  if (end >= size) end = size - 1;
  return { start, end };
}

async function serve(req: Request, includeBody: boolean): Promise<Response> {
  const limited = enforceRateLimit(req, 'storage:local-get', 600, 60_000);
  if (limited) return limited;

  if (getEnv().STORAGE_DRIVER !== 'local') {
    return jsonError(404, 'not_found', 'Ruta nu este disponibilă.');
  }

  const claims = verifyLocalStorageToken(new URL(req.url).searchParams.get('token'), 'get');
  if (!claims) return jsonError(403, 'forbidden', 'Link media invalid sau expirat.');

  try {
    const info = await statLocalObject(claims.key);
    if (!info || info.size === 0) return jsonError(404, 'not_found', 'Fișierul nu există.');

    const remainingTtl = Math.max(0, claims.exp - Math.floor(Date.now() / 1000));
    const headers = new Headers({
      'Content-Type': claims.contentType || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': `private, max-age=${remainingTtl}`,
      'Content-Disposition': 'inline',
      'Last-Modified': info.mtime.toUTCString(),
      'Cross-Origin-Resource-Policy': 'same-site',
    });

    const range = parseRange(req.headers.get('range'), info.size);
    if (range === 'unsatisfiable') {
      headers.set('Content-Range', `bytes */${info.size}`);
      return new Response(null, { status: 416, headers });
    }

    const start = range?.start ?? 0;
    const end = range?.end ?? info.size - 1;
    headers.set('Content-Length', String(end - start + 1));
    if (range) headers.set('Content-Range', `bytes ${start}-${end}/${info.size}`);
    const status = range ? 206 : 200;

    if (!includeBody) return new Response(null, { status, headers });

    const nodeStream = openLocalObjectStream(claims.key, start, end);
    req.signal?.addEventListener('abort', () => nodeStream.destroy(), { once: true });
    const body = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
    return new Response(body, { status, headers });
  } catch (err) {
    return internalError('storage:local-get', err);
  }
}

export async function GET(req: Request): Promise<Response> {
  return serve(req, true);
}

export async function HEAD(req: Request): Promise<Response> {
  return serve(req, false);
}
