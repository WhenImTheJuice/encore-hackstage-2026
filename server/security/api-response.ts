/**
 * JSON response helpers for API routes: uniform ApiError envelope, no-store caching,
 * Zod body parsing and rate-limit responses. Never echoes secrets or stack traces.
 */
import type { ZodTypeAny, z } from 'zod';
import type { ApiErrorCode } from '@/shared/contracts';
import { checkRateLimit, getClientKey, type RateLimitResult } from '@/server/security/rate-limit';

const NO_STORE = 'no-store, max-age=0';

export function jsonOk<T>(data: T, init: { status?: number; headers?: HeadersInit } = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', NO_STORE);
  return new Response(JSON.stringify(data), { status: init.status ?? 200, headers });
}

export function jsonError(
  status: number,
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
  headers?: HeadersInit,
): Response {
  return jsonOk(
    { error: { code, message: message.slice(0, 500), ...(details ? { details } : {}) } },
    { status, headers },
  );
}

export function rateLimitedResponse(result: RateLimitResult): Response {
  const retryAfterS = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
  return jsonError(429, 'rate_limited', 'Prea multe cereri. Încearcă din nou în câteva secunde.', { retryAfterS }, {
    'Retry-After': String(retryAfterS),
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': '0',
  });
}

/** Applies a per-client sliding-window limit. Returns a 429 Response when exceeded, else null. */
export function enforceRateLimit(
  req: { headers: Headers },
  bucket: string,
  limit: number,
  windowMs: number,
): Response | null {
  const result = checkRateLimit(getClientKey(req, bucket), limit, windowMs);
  return result.allowed ? null : rateLimitedResponse(result);
}

export type ParsedBody<S extends ZodTypeAny> = { ok: true; data: z.output<S> } | { ok: false; response: Response };

/**
 * Reads a JSON body (bounded) and validates it with `schema`.
 * `allowEmpty` treats an empty body as `{}` (useful for optional-body POSTs).
 */
export async function parseJsonBody<S extends ZodTypeAny>(
  req: Request,
  schema: S,
  opts: { maxBytes?: number; allowEmpty?: boolean } = {},
): Promise<ParsedBody<S>> {
  const maxBytes = opts.maxBytes ?? 64 * 1024;
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, response: jsonError(413, 'payload_too_large', 'Corpul cererii este prea mare.') };
  }
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, response: jsonError(400, 'bad_request', 'Corpul cererii nu a putut fi citit.') };
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return { ok: false, response: jsonError(413, 'payload_too_large', 'Corpul cererii este prea mare.') };
  }
  let raw: unknown = {};
  if (text.trim().length > 0) {
    try {
      raw = JSON.parse(text);
    } catch {
      return { ok: false, response: jsonError(400, 'bad_request', 'JSON invalid.') };
    }
  } else if (!opts.allowEmpty) {
    return { ok: false, response: jsonError(400, 'bad_request', 'Corpul cererii lipsește.') };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message }));
    return { ok: false, response: jsonError(400, 'validation_failed', 'Date invalide.', { issues }) };
  }
  return { ok: true, data: parsed.data };
}

/** Safe log line for unexpected errors: name + truncated message, never request bodies or env. */
export function logServerError(scope: string, err: unknown): void {
  const name = err instanceof Error ? err.name : 'Error';
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${scope}] ${name}: ${message.replace(/\s+/g, ' ').slice(0, 300)}`);
}

export function internalError(scope: string, err: unknown): Response {
  logServerError(scope, err);
  return jsonError(500, 'internal_error', 'Eroare internă. Încearcă din nou.');
}
