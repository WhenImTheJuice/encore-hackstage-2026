import { ZodError, type ZodTypeAny, type z } from 'zod';
import { internalError, jsonError } from '@/server/security/api-response';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** One wrapper for the Encore routes: friendly Romanian errors, never a stack trace. */
export async function handle(scope: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError) return jsonError(err.status, err.status === 401 ? 'unauthorized' : err.status === 404 ? 'not_found' : 'bad_request', err.message);
    if (err instanceof ZodError) return jsonError(400, 'bad_request', err.issues[0]?.message ?? 'Date invalide.');
    const code = (err as { code?: string }).code;
    if (code === '23514' || code === '22P02' || code === '22007' || code === '22008') return jsonError(400, 'bad_request', 'Date invalide.');
    return internalError(scope, err);
  }
}

export async function body<S extends ZodTypeAny>(req: Request, schema: S): Promise<z.infer<S>> {
  const raw = await req.text();
  if (raw.length > 32 * 1024) throw new HttpError(413, 'Prea mult text.');
  let data: unknown;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new HttpError(400, 'Date invalide.');
  }
  return schema.parse(data);
}
